"""Servidor local e API REST do sistema Caixa do Posto.

Usa apenas a biblioteca padrão do Python (sem dependências externas),
facilitando a execução direta no Windows, Linux ou macOS.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import platform
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import db
import updater


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True

STATIC_DIR = Path(__file__).resolve().parent / "static"
ASSETS_DIR = Path(__file__).resolve().parent / "caixa_assets"

mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("image/png", ".png")
mimetypes.add_type("image/webp", ".webp")


def parse_float(value: Any, default: float = 0.0) -> float:
    if value is None or value == "":
        return default
    if isinstance(value, (int, float)):
        return round(float(value), 2)
    text = str(value).strip().replace("R$", "").replace(" ", "")
    if "," in text and "." in text:
        text = text.replace(".", "").replace(",", ".")
    elif "," in text:
        text = text.replace(",", ".")
    try:
        return round(float(text), 2)
    except ValueError:
        return default


def find_free_port(preferred: int = 8765) -> int:
    for port in (preferred, *range(8766, 8799), 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue
    return preferred


def open_app_window(url: str) -> None:
    """Abre o sistema em modo janela dedicada (app) no Edge/Chrome quando disponível."""
    system = platform.system().lower()
    candidates: list[str] = []
    popen_kwargs: dict[str, Any] = {
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }

    if system == "windows":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        program_files = os.environ.get("ProgramFiles", r"C:\Program Files")
        program_files_x86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
        local_app = os.environ.get("LOCALAPPDATA", "")
        candidates = [
            os.path.join(program_files_x86, "Microsoft", "Edge", "Application", "msedge.exe"),
            os.path.join(program_files, "Microsoft", "Edge", "Application", "msedge.exe"),
            os.path.join(program_files, "Google", "Chrome", "Application", "chrome.exe"),
            os.path.join(program_files_x86, "Google", "Chrome", "Application", "chrome.exe"),
            os.path.join(local_app, "Google", "Chrome", "Application", "chrome.exe"),
        ]
    elif system == "linux":
        for cmd in ("google-chrome", "chromium", "chromium-browser", "microsoft-edge"):
            found = shutil.which(cmd)
            if found:
                candidates.append(found)
    elif system == "darwin":
        candidates = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]

    for browser_path in candidates:
        if browser_path and os.path.exists(browser_path):
            try:
                subprocess.Popen(
                    [browser_path, f"--app={url}", "--window-size=1360,860"],
                    **popen_kwargs,
                )
                return
            except OSError:
                pass

    webbrowser.open(url)


def check_existing_instance(port: int) -> tuple[bool, str]:
    """Verifica se o Caixa do Posto já está rodando e retorna (rodando, versao)."""
    import urllib.request

    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=0.6) as resp:
            if resp.status == 200:
                payload = json.loads(resp.read().decode("utf-8"))
                if payload.get("app") == "caixa-posto":
                    return True, str(payload.get("version", "")).strip()
    except Exception:
        return False, ""
    return False, ""


def request_shutdown_existing(port: int) -> None:
    """Pede para uma instância antiga na mesma porta encerrar para subir a versão nova."""
    import urllib.request

    try:
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/shutdown", data=b"{}", method="POST")
        with urllib.request.urlopen(req, timeout=1.0):
            pass
    except Exception:
        pass


def safe_print(*args: Any, **kwargs: Any) -> None:
    if sys.stdout is not None:
        try:
            print(*args, **kwargs)
        except OSError:
            pass


class CaixaRequestHandler(BaseHTTPRequestHandler):
    server_version = "CaixaPosto/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Mantém o terminal limpo no Windows
        if os.environ.get("CAIXA_DEBUG") == "1":
            super().log_message(format, *args)

    def send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_error_json(self, message: str, status: int = HTTPStatus.BAD_REQUEST) -> None:
        self.send_json({"error": message}, status=status)

    def read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
            return parsed if isinstance(parsed, dict) else {}
        except (UnicodeDecodeError, json.JSONDecodeError):
            return {}

    def serve_file_from_dir(self, base_dir: Path, rel: str, cache_header: str = "no-cache") -> None:
        target = (base_dir / rel).resolve()
        if not str(target).startswith(str(base_dir.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Arquivo não encontrado")
            return

        content_type, _ = mimetypes.guess_type(str(target))
        if not content_type:
            content_type = "application/octet-stream"
        if content_type.startswith("text/") or content_type in ("application/javascript", "application/json"):
            content_type += "; charset=utf-8"

        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache_header)
        self.end_headers()
        self.wfile.write(data)

    def serve_static(self, req_path: str) -> None:
        if req_path.startswith("/caixa_assets/"):
            rel = req_path[len("/caixa_assets/") :]
            self.serve_file_from_dir(ASSETS_DIR, rel, cache_header="public, max-age=3600")
            return

        if req_path in ("", "/"):
            rel = "index.html"
        else:
            rel = req_path.lstrip("/")
        self.serve_file_from_dir(STATIC_DIR, rel, cache_header="no-cache")

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if not path.startswith("/api/"):
            self.serve_static(path)
            return

        if path == "/api/health":
            self.send_json(
                {
                    "ok": True,
                    "app": "caixa-posto",
                    "version": updater.get_local_version_info()["version"],
                }
            )
            return

        if path == "/api/update/check":
            self.send_json(updater.check_for_updates())
            return

        try:
            with db.get_conn() as conn:
                if path == "/api/bootstrap":
                    self.send_json(
                        {
                            "today": db.today_iso(),
                            "version_info": updater.get_local_version_info(),
                            "denominations": [
                                {"key": k, "label": lbl, "value": val, "kind": kind, "icon": icon}
                                for k, lbl, val, kind, icon in db.DENOMINATIONS
                            ],
                            "settings": db.get_settings(conn),
                            "attendants": db.list_attendants(conn),
                            "badges": db.get_dashboard_badges(conn),
                        }
                    )
                    return

                if path == "/api/attendants":
                    self.send_json({"attendants": db.list_attendants(conn)})
                    return

                if path == "/api/closings":
                    closing_date = qs.get("date", [db.today_iso()])[0] or db.today_iso()
                    closing = db.get_or_create_closing(conn, closing_date)
                    self.send_json(
                        {
                            "closing": closing,
                            "badges": db.get_dashboard_badges(conn),
                        }
                    )
                    return

                if path == "/api/expenses":
                    status_filter = qs.get("status", ["all"])[0]
                    if status_filter == "pendentes":
                        rows = conn.execute(
                            "SELECT * FROM expenses WHERE status != 'baixada' ORDER BY expense_date DESC, id DESC"
                        ).fetchall()
                    elif status_filter in ("aguardando_envio", "enviada_zimbra", "lancado_pg_stone", "baixada"):
                        rows = conn.execute(
                            "SELECT * FROM expenses WHERE status = ? ORDER BY expense_date DESC, id DESC",
                            (status_filter,),
                        ).fetchall()
                    else:
                        rows = conn.execute(
                            """
                            SELECT * FROM expenses
                            ORDER BY CASE status WHEN 'baixada' THEN 1 ELSE 0 END, expense_date DESC, id DESC
                            """
                        ).fetchall()
                    expenses = [dict(r) for r in rows]
                    pending_total = round(
                        sum(float(e["amount"]) for e in expenses if e["status"] != "baixada"), 2
                    )
                    settled_total = round(
                        sum(float(e["amount"]) for e in expenses if e["status"] == "baixada"), 2
                    )
                    self.send_json(
                        {
                            "expenses": expenses,
                            "pending_total": pending_total,
                            "settled_total": settled_total,
                            "badges": db.get_dashboard_badges(conn),
                        }
                    )
                    return

                if path == "/api/shortages":
                    status_filter = qs.get("status", ["all"])[0]
                    att_id = qs.get("attendant_id", [""])[0]
                    clauses = []
                    params: list[Any] = []
                    if status_filter in ("aberta", "cobrada", "cancelada"):
                        clauses.append("s.status = ?")
                        params.append(status_filter)
                    if att_id:
                        clauses.append("s.attendant_id = ?")
                        params.append(int(att_id))
                    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
                    rows = conn.execute(
                        f"""
                        SELECT s.*, a.name AS attendant_name, a.shift AS attendant_shift
                        FROM shortages s
                        LEFT JOIN attendants a ON a.id = s.attendant_id
                        {where_sql}
                        ORDER BY CASE s.status WHEN 'aberta' THEN 0 ELSE 1 END, s.shortage_date DESC, s.id DESC
                        """,
                        params,
                    ).fetchall()
                    shortages = [dict(r) for r in rows]
                    open_total = round(
                        sum(float(s["amount"]) for s in shortages if s["status"] == "aberta"), 2
                    )
                    settled_total = round(
                        sum(float(s["amount"]) for s in shortages if s["status"] == "cobrada"), 2
                    )
                    self.send_json(
                        {
                            "shortages": shortages,
                            "open_total": open_total,
                            "settled_total": settled_total,
                            "badges": db.get_dashboard_badges(conn),
                        }
                    )
                    return

                if path == "/api/occurrences":
                    kind = qs.get("kind", ["all"])[0]
                    status_filter = qs.get("status", ["all"])[0]
                    att_id = qs.get("attendant_id", [""])[0]
                    clauses = []
                    params = []
                    if kind in ("pix_cnpj", "premmia"):
                        clauses.append("o.kind = ?")
                        params.append(kind)
                    if status_filter == "pendentes":
                        clauses.append(
                            "((o.kind = 'pix_cnpj' AND o.status != 'whatsapp_lancado') OR (o.kind = 'premmia' AND o.status != 'concluida'))"
                        )
                    elif status_filter and status_filter != "all":
                        clauses.append("o.status = ?")
                        params.append(status_filter)
                    if att_id:
                        clauses.append("o.attendant_id = ?")
                        params.append(int(att_id))
                    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
                    rows = conn.execute(
                        f"""
                        SELECT o.*, a.name AS attendant_name
                        FROM occurrences o
                        LEFT JOIN attendants a ON a.id = o.attendant_id
                        {where_sql}
                        ORDER BY o.occurrence_date DESC, o.id DESC
                        """,
                        params,
                    ).fetchall()
                    self.send_json(
                        {
                            "occurrences": [dict(r) for r in rows],
                            "settings": db.get_settings(conn),
                            "badges": db.get_dashboard_badges(conn),
                        }
                    )
                    return

                if path == "/api/history/closings":
                    rows = conn.execute(
                        "SELECT * FROM daily_closings WHERE period = 'dia' ORDER BY closing_date DESC, id DESC LIMIT 120"
                    ).fetchall()
                    items = []
                    for r in rows:
                        payload = db.build_closing_payload(conn, dict(r))
                        items.append(
                            {
                                "id": payload["id"],
                                "closing_date": payload["closing_date"],
                                "status": payload["status"],
                                "updated_at": payload["updated_at"],
                                "summary": payload["summary"],
                                "attendant_count": payload["summary"]["total_boxes"],
                                "filled_boxes": payload["summary"]["filled_boxes"],
                                "shortage_boxes": sum(
                                    1 for b in payload["attendant_boxes"] if b["box_status"] == "falta"
                                ),
                                "surplus_boxes": sum(
                                    1 for b in payload["attendant_boxes"] if b["box_status"] == "sobra"
                                ),
                            }
                        )
                    self.send_json({"closings": items})
                    return

                if path.startswith("/api/history/attendant/"):
                    att_id = int(path.rsplit("/", 1)[-1])
                    att_row = conn.execute("SELECT * FROM attendants WHERE id = ?", (att_id,)).fetchone()
                    if not att_row:
                        self.send_error_json("Frentista não encontrado", HTTPStatus.NOT_FOUND)
                        return

                    box_rows = conn.execute(
                        """
                        SELECT ac.*, dc.closing_date, dc.period
                        FROM attendant_closings ac
                        JOIN daily_closings dc ON dc.id = ac.closing_id
                        WHERE ac.attendant_id = ?
                          AND (
                              ac.system_requested != 0
                              OR ac.loose_cash != 0
                              OR ac.drops_json != '[]'
                              OR ac.denominations_json != '{}'
                              OR ac.notes != ''
                              OR ac.absence_type != ''
                          )
                        ORDER BY dc.closing_date DESC, ac.id DESC
                        """,
                        (att_id,),
                    ).fetchall()

                    occurrences = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM occurrences WHERE attendant_id = ? ORDER BY occurrence_date DESC, id DESC",
                            (att_id,),
                        ).fetchall()
                    ]

                    entries = []
                    total_shortage = 0.0
                    total_surplus = 0.0
                    for br in box_rows:
                        b = dict(br)
                        absence_type = str(b.get("absence_type") or "").strip().lower()
                        if absence_type not in ("folga", "atestado"):
                            absence_type = ""
                        drops = db.safe_json_loads(b["drops_json"], [])
                        denoms = db.safe_json_loads(b["denominations_json"], {})
                        delivered = round(
                            db.calc_drops_total(drops)
                            + db.calc_denominations_total(denoms)
                            + float(b["loose_cash"] or 0),
                            2,
                        )
                        resolved_occ = round(
                            sum(
                                float(o["amount"] or 0)
                                for o in occurrences
                                if (o["closing_id"] == b["closing_id"] or (o["closing_id"] is None and o["occurrence_date"] == b["closing_date"]))
                                and (
                                    (o["kind"] == "pix_cnpj" and o["status"] == "whatsapp_lancado")
                                    or (o["kind"] == "premmia" and o["status"] == "concluida")
                                )
                            ),
                            2,
                        )
                        req = round(float(b["system_requested"] or 0), 2)
                        diff = 0.0 if absence_type else round(delivered + resolved_occ - req, 2)
                        if not absence_type:
                            if diff < -0.005:
                                total_shortage += abs(diff)
                            elif diff > 0.005:
                                total_surplus += diff
                        entries.append(
                            {
                                "id": b["id"],
                                "closing_id": b["closing_id"],
                                "closing_date": b["closing_date"],
                                "period": b["period"],
                                "system_requested": req,
                                "total_delivered": delivered,
                                "resolved_occurrences": resolved_occ,
                                "difference": diff,
                                "absence_type": absence_type,
                                "notes": b["notes"],
                                "drops_count": len(drops),
                            }
                        )

                    shortages = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM shortages WHERE attendant_id = ? ORDER BY shortage_date DESC, id DESC",
                            (att_id,),
                        ).fetchall()
                    ]
                    open_debt = round(
                        sum(float(s["amount"]) for s in shortages if s["status"] == "aberta"), 2
                    )
                    self.send_json(
                        {
                            "attendant": dict(att_row),
                            "entries": entries,
                            "shortages": shortages,
                            "occurrences": occurrences,
                            "stats": {
                                "total_entries": len(entries),
                                "total_shortage": round(total_shortage, 2),
                                "total_surplus": round(total_surplus, 2),
                                "open_debt": open_debt,
                            },
                        }
                    )
                    return

                if path == "/api/backup":
                    if not db.DB_PATH.exists():
                        self.send_error_json("Banco de dados ainda não existe", HTTPStatus.NOT_FOUND)
                        return
                    data = db.DB_PATH.read_bytes()
                    fname = f"backup_caixa_posto_{db.today_iso()}.db"
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return

                self.send_error_json("Rota não encontrada", HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self.send_error_json(f"Erro interno: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        body = self.read_json_body()

        if path == "/api/shutdown":
            self.send_json({"ok": True, "message": "Encerrando Caixa do Posto..."})
            threading.Timer(0.25, self.server.shutdown).start()
            return

        if path == "/api/update/apply":
            try:
                result = updater.apply_update()
            except Exception as exc:
                self.send_error_json(f"Falha ao atualizar: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)
                return

            port = self.server.server_address[1]
            result["restarting"] = True
            self.send_json(result)

            def _restart() -> None:
                try:
                    updater.spawn_restarted_server(port, os.getpid())
                finally:
                    self.server.shutdown()

            threading.Timer(0.35, _restart).start()
            return

        try:
            with db.get_conn() as conn:
                if path == "/api/attendants":
                    name = str(body.get("name", "")).strip()
                    if not name:
                        self.send_error_json("Informe o nome do frentista")
                        return
                    shift = str(body.get("shift", "manha"))
                    if shift not in ("manha", "tarde", "intermediario"):
                        shift = "manha"
                    status = str(body.get("status", "ativo"))
                    if status not in ("ativo", "treinamento", "inativo"):
                        status = "ativo"
                    max_order = conn.execute("SELECT COALESCE(MAX(display_order), 0) FROM attendants").fetchone()[0]
                    notes = str(body.get("notes", "")).strip()
                    # Novo frentista ativo só passa a valer a partir de hoje (ou da data informada), preservando datas anteriores
                    raw_active_from = str(body.get("active_from", "")).strip()
                    active_from = raw_active_from if raw_active_from else (db.today_iso() if status == "ativo" else "")
                    cur = conn.execute(
                        """
                        INSERT INTO attendants (name, shift, status, display_order, notes, active_from, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (name, shift, status, max_order + 1, notes, active_from, db.now_iso()),
                    )
                    self.send_json(
                        {"id": cur.lastrowid, "attendants": db.list_attendants(conn)},
                        status=HTTPStatus.CREATED,
                    )
                    return

                if path.startswith("/api/closings/") and path.endswith("/autosave"):
                    parts = path.strip("/").split("/")
                    closing_id = int(parts[2])
                    existing = conn.execute("SELECT * FROM daily_closings WHERE id = ?", (closing_id,)).fetchone()
                    if not existing:
                        self.send_error_json("Fechamento não encontrado", HTTPStatus.NOT_FOUND)
                        return
                    system_req = parse_float(body.get("system_cash_requested"), existing["system_cash_requested"])
                    change_fund = parse_float(body.get("change_fund"), existing["change_fund"])
                    supplies = parse_float(body.get("supplies_amount"), existing["supplies_amount"])
                    extra_shortage = parse_float(body.get("extra_shortage_manual"), existing["extra_shortage_manual"])
                    denoms_json = (
                        json.dumps(body["denominations"], ensure_ascii=False)
                        if "denominations" in body and isinstance(body["denominations"], dict)
                        else existing["denominations_json"]
                    )
                    bags_json = (
                        json.dumps(body["sealed_bags"], ensure_ascii=False)
                        if "sealed_bags" in body and isinstance(body["sealed_bags"], list)
                        else existing["sealed_bags_json"]
                    )
                    notes = str(body.get("notes", existing["notes"]))
                    conn.execute(
                        """
                        UPDATE daily_closings
                        SET system_cash_requested = ?, change_fund = ?, denominations_json = ?,
                            sealed_bags_json = ?, supplies_amount = ?, extra_shortage_manual = ?,
                            notes = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            system_req,
                            change_fund,
                            denoms_json,
                            bags_json,
                            supplies,
                            extra_shortage,
                            notes,
                            db.now_iso(),
                            closing_id,
                        ),
                    )
                    self.send_json({"ok": True})
                    return

                if path.startswith("/api/attendant-closings/") and path.endswith("/transfer-shortage"):
                    parts = path.strip("/").split("/")
                    ac_id = int(parts[2])
                    ac = conn.execute(
                        """
                        SELECT ac.*, dc.closing_date, a.name AS attendant_name
                        FROM attendant_closings ac
                        JOIN daily_closings dc ON dc.id = ac.closing_id
                        JOIN attendants a ON a.id = ac.attendant_id
                        WHERE ac.id = ?
                        """,
                        (ac_id,),
                    ).fetchone()
                    if not ac:
                        self.send_error_json("Caixa do frentista não encontrado", HTTPStatus.NOT_FOUND)
                        return

                    drops = db.safe_json_loads(ac["drops_json"], [])
                    denoms = db.safe_json_loads(ac["denominations_json"], {})
                    delivered = round(
                        db.calc_drops_total(drops) + db.calc_denominations_total(denoms) + float(ac["loose_cash"] or 0),
                        2,
                    )
                    resolved_occ = round(
                        float(
                            conn.execute(
                                """
                                SELECT COALESCE(SUM(amount), 0)
                                FROM occurrences
                                WHERE attendant_id = ?
                                  AND (closing_id = ? OR (closing_id IS NULL AND occurrence_date = ?))
                                  AND (
                                      (kind = 'pix_cnpj' AND status = 'whatsapp_lancado')
                                      OR (kind = 'premmia' AND status = 'concluida')
                                  )
                                """,
                                (ac["attendant_id"], ac["closing_id"], ac["closing_date"]),
                            ).fetchone()[0]
                        ),
                        2,
                    )
                    req = round(float(ac["system_requested"] or 0), 2)
                    diff = round(delivered + resolved_occ - req, 2)
                    amount = parse_float(body.get("amount"), abs(diff) if diff < 0 else 0.0)
                    if amount <= 0:
                        self.send_error_json("Este caixa não possui valor de falta para transferir")
                        return

                    reason_cat = str(body.get("reason_category", "impericia"))
                    reason = str(body.get("reason", "")).strip() or ac["notes"] or "Falta no fechamento do caixa"
                    existing = conn.execute(
                        "SELECT id FROM shortages WHERE attendant_closing_id = ?",
                        (ac_id,),
                    ).fetchone()

                    if existing:
                        conn.execute(
                            """
                            UPDATE shortages
                            SET amount = ?, reason_category = ?, reason = ?, status = 'aberta',
                                settled_at = '', settlement_note = ''
                            WHERE id = ?
                            """,
                            (amount, reason_cat, reason, existing["id"]),
                        )
                        shortage_id = existing["id"]
                    else:
                        cur = conn.execute(
                            """
                            INSERT INTO shortages (
                                shortage_date, attendant_id, attendant_closing_id, origin,
                                amount, reason_category, reason, status, created_at
                            ) VALUES (?, ?, ?, 'frentista', ?, ?, ?, 'aberta', ?)
                            """,
                            (
                                ac["closing_date"],
                                ac["attendant_id"],
                                ac_id,
                                amount,
                                reason_cat,
                                reason,
                                db.now_iso(),
                            ),
                        )
                        shortage_id = cur.lastrowid

                    conn.execute(
                        "UPDATE attendant_closings SET shortage_transferred = 1, updated_at = ? WHERE id = ?",
                        (db.now_iso(), ac_id),
                    )
                    closing_row = conn.execute(
                        "SELECT * FROM daily_closings WHERE id = ?", (ac["closing_id"],)
                    ).fetchone()
                    self.send_json(
                        {
                            "shortage_id": shortage_id,
                            "closing": db.build_closing_payload(conn, dict(closing_row)),
                            "badges": db.get_dashboard_badges(conn),
                        }
                    )
                    return

                if path == "/api/expenses":
                    desc = str(body.get("description", "")).strip()
                    amount = parse_float(body.get("amount"), 0.0)
                    if not desc or amount <= 0:
                        self.send_error_json("Informe a descrição e um valor maior que zero")
                        return
                    expense_date = str(body.get("expense_date", db.today_iso())) or db.today_iso()
                    category = str(body.get("category", "Operacional")).strip() or "Operacional"
                    invoice_number = str(body.get("invoice_number", "")).strip()
                    authorized_by = str(body.get("authorized_by", "")).strip()
                    status = str(body.get("status", "aguardando_envio"))
                    if status not in ("aguardando_envio", "enviada_zimbra", "lancado_pg_stone", "baixada"):
                        status = "aguardando_envio"
                    ts = db.now_iso()
                    sent_at = ts if status in ("enviada_zimbra", "lancado_pg_stone", "baixada") else ""
                    settled_at = ts if status == "baixada" else ""
                    notes = str(body.get("notes", "")).strip()
                    cur = conn.execute(
                        """
                        INSERT INTO expenses (
                            expense_date, description, amount, category, invoice_number,
                            authorized_by, status, sent_at, settled_at, notes, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            expense_date,
                            desc,
                            amount,
                            category,
                            invoice_number,
                            authorized_by,
                            status,
                            sent_at,
                            settled_at,
                            notes,
                            ts,
                        ),
                    )
                    self.send_json(
                        {"id": cur.lastrowid, "badges": db.get_dashboard_badges(conn)},
                        status=HTTPStatus.CREATED,
                    )
                    return

                if path == "/api/shortages":
                    amount = parse_float(body.get("amount"), 0.0)
                    if amount <= 0:
                        self.send_error_json("Informe um valor de falta maior que zero")
                        return
                    origin = str(body.get("origin", "frentista"))
                    if origin not in ("frentista", "gerente"):
                        origin = "frentista"
                    att_id = body.get("attendant_id")
                    att_id = int(att_id) if att_id not in (None, "", 0, "0") and origin == "frentista" else None
                    shortage_date = str(body.get("shortage_date", db.today_iso())) or db.today_iso()
                    reason_cat = str(body.get("reason_category", "impericia"))
                    reason = str(body.get("reason", "")).strip()
                    cur = conn.execute(
                        """
                        INSERT INTO shortages (
                            shortage_date, attendant_id, origin, amount, reason_category,
                            reason, status, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 'aberta', ?)
                        """,
                        (shortage_date, att_id, origin, amount, reason_cat, reason, db.now_iso()),
                    )
                    self.send_json(
                        {"id": cur.lastrowid, "badges": db.get_dashboard_badges(conn)},
                        status=HTTPStatus.CREATED,
                    )
                    return

                if path == "/api/occurrences":
                    kind = str(body.get("kind", "pix_cnpj"))
                    if kind not in ("pix_cnpj", "premmia"):
                        self.send_error_json("Tipo de ocorrência inválido")
                        return
                    default_status = "whatsapp_pendente" if kind == "pix_cnpj" else "aguardando_portal"
                    status = str(body.get("status", default_status)) or default_status
                    amount = parse_float(body.get("amount"), 0.0)
                    occ_date = str(body.get("occurrence_date", db.today_iso())) or db.today_iso()
                    closing_id = body.get("closing_id")
                    closing_id = int(closing_id) if closing_id not in (None, "", 0, "0") else None
                    att_id = body.get("attendant_id")
                    att_id = int(att_id) if att_id not in (None, "", 0, "0") else None
                    whatsapp_ref = str(body.get("whatsapp_ref", "")).strip()
                    notes = str(body.get("notes", "")).strip()
                    ts = db.now_iso()
                    cur = conn.execute(
                        """
                        INSERT INTO occurrences (
                            occurrence_date, closing_id, attendant_id, kind, amount,
                            status, whatsapp_ref, notes, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (occ_date, closing_id, att_id, kind, amount, status, whatsapp_ref, notes, ts, ts),
                    )
                    self.send_json(
                        {"id": cur.lastrowid, "badges": db.get_dashboard_badges(conn)},
                        status=HTTPStatus.CREATED,
                    )
                    return

                self.send_error_json("Rota POST não encontrada", HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self.send_error_json(f"Erro interno: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        body = self.read_json_body()

        try:
            with db.get_conn() as conn:
                if path == "/api/settings":
                    if "whatsapp_pix_marker" in body:
                        body["whatsapp_pix_marker_updated"] = db.now_iso()
                    settings = db.update_settings(conn, body)
                    self.send_json({"settings": settings})
                    return

                if path.startswith("/api/attendants/"):
                    att_id = int(path.rsplit("/", 1)[-1])
                    existing = conn.execute("SELECT * FROM attendants WHERE id = ?", (att_id,)).fetchone()
                    if not existing:
                        self.send_error_json("Frentista não encontrado", HTTPStatus.NOT_FOUND)
                        return
                    name = str(body.get("name", existing["name"])).strip() or existing["name"]
                    shift = str(body.get("shift", existing["shift"]))
                    if shift not in ("manha", "tarde", "intermediario"):
                        shift = existing["shift"]
                    status = str(body.get("status", existing["status"]))
                    if status not in ("ativo", "treinamento", "inativo"):
                        status = existing["status"]
                    display_order = int(body.get("display_order", existing["display_order"]) or existing["display_order"])
                    notes = str(body.get("notes", existing["notes"])).strip()
                    today = db.today_iso()

                    # Se ativou um frentista que não era ativo (ex: novato), passa a valer somente a partir de hoje
                    active_from = existing["active_from"] or ""
                    if "active_from" in body and str(body.get("active_from") or "").strip():
                        active_from = str(body.get("active_from")).strip()
                    elif status == "ativo" and existing["status"] != "ativo":
                        active_from = today
                    elif status == "ativo" and not active_from:
                        active_from = today

                    conn.execute(
                        """
                        UPDATE attendants
                        SET name = ?, shift = ?, status = ?, display_order = ?, notes = ?, active_from = ?
                        WHERE id = ?
                        """,
                        (name, shift, status, display_order, notes, active_from, att_id),
                    )

                    # Edições de nome/turno valem somente de hoje em diante (preserva datas passadas intactas!)
                    conn.execute(
                        """
                        UPDATE attendant_closings
                        SET snapshot_name = ?, snapshot_shift = ?
                        WHERE attendant_id = ?
                          AND closing_id IN (SELECT id FROM daily_closings WHERE closing_date >= ?)
                        """,
                        (name, shift, att_id, today),
                    )
                    self.send_json({"attendants": db.list_attendants(conn)})
                    return

                if path.startswith("/api/closings/"):
                    closing_id = int(path.rsplit("/", 1)[-1])
                    existing = conn.execute("SELECT * FROM daily_closings WHERE id = ?", (closing_id,)).fetchone()
                    if not existing:
                        self.send_error_json("Fechamento não encontrado", HTTPStatus.NOT_FOUND)
                        return
                    system_req = parse_float(body.get("system_cash_requested"), existing["system_cash_requested"])
                    change_fund = parse_float(body.get("change_fund"), existing["change_fund"])
                    supplies = parse_float(body.get("supplies_amount"), existing["supplies_amount"])
                    extra_shortage = parse_float(body.get("extra_shortage_manual"), existing["extra_shortage_manual"])
                    denoms_json = (
                        json.dumps(body["denominations"], ensure_ascii=False)
                        if "denominations" in body and isinstance(body["denominations"], dict)
                        else existing["denominations_json"]
                    )
                    bags_json = (
                        json.dumps(body["sealed_bags"], ensure_ascii=False)
                        if "sealed_bags" in body and isinstance(body["sealed_bags"], list)
                        else existing["sealed_bags_json"]
                    )
                    notes = str(body.get("notes", existing["notes"]))
                    status = str(body.get("status", existing["status"]))
                    if status not in ("aberto", "fechado"):
                        status = existing["status"]
                    conn.execute(
                        """
                        UPDATE daily_closings
                        SET system_cash_requested = ?, change_fund = ?, denominations_json = ?,
                            sealed_bags_json = ?, supplies_amount = ?, extra_shortage_manual = ?,
                            notes = ?, status = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            system_req,
                            change_fund,
                            denoms_json,
                            bags_json,
                            supplies,
                            extra_shortage,
                            notes,
                            status,
                            db.now_iso(),
                            closing_id,
                        ),
                    )
                    updated = conn.execute("SELECT * FROM daily_closings WHERE id = ?", (closing_id,)).fetchone()
                    self.send_json(
                        {
                            "closing": db.build_closing_payload(conn, dict(updated)),
                            "badges": db.get_dashboard_badges(conn),
                        }
                    )
                    return

                if path.startswith("/api/attendant-closings/"):
                    ac_id = int(path.rsplit("/", 1)[-1])
                    existing = conn.execute("SELECT * FROM attendant_closings WHERE id = ?", (ac_id,)).fetchone()
                    if not existing:
                        self.send_error_json("Caixa do frentista não encontrado", HTTPStatus.NOT_FOUND)
                        return

                    system_req = parse_float(body.get("system_requested"), existing["system_requested"])
                    loose_cash = parse_float(body.get("loose_cash"), existing["loose_cash"])
                    drops_json = (
                        json.dumps(body["drops"], ensure_ascii=False)
                        if "drops" in body and isinstance(body["drops"], list)
                        else existing["drops_json"]
                    )
                    denoms_json = (
                        json.dumps(body["denominations"], ensure_ascii=False)
                        if "denominations" in body and isinstance(body["denominations"], dict)
                        else existing["denominations_json"]
                    )
                    notes = str(body.get("notes", existing["notes"]))
                    absence_type = existing["absence_type"] or ""
                    if "absence_type" in body:
                        raw_abs = str(body.get("absence_type") or "").strip().lower()
                        absence_type = raw_abs if raw_abs in ("folga", "atestado") else ""
                    conn.execute(
                        """
                        UPDATE attendant_closings
                        SET system_requested = ?, drops_json = ?, denominations_json = ?,
                            loose_cash = ?, notes = ?, absence_type = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (system_req, drops_json, denoms_json, loose_cash, notes, absence_type, db.now_iso(), ac_id),
                    )
                    closing_row = conn.execute(
                        "SELECT * FROM daily_closings WHERE id = ?", (existing["closing_id"],)
                    ).fetchone()
                    self.send_json(
                        {
                            "closing": db.build_closing_payload(conn, dict(closing_row)),
                            "badges": db.get_dashboard_badges(conn),
                        }
                    )
                    return

                if path.startswith("/api/expenses/"):
                    exp_id = int(path.rsplit("/", 1)[-1])
                    existing = conn.execute("SELECT * FROM expenses WHERE id = ?", (exp_id,)).fetchone()
                    if not existing:
                        self.send_error_json("Despesa não encontrada", HTTPStatus.NOT_FOUND)
                        return
                    desc = str(body.get("description", existing["description"])).strip() or existing["description"]
                    amount = parse_float(body.get("amount"), existing["amount"])
                    expense_date = str(body.get("expense_date", existing["expense_date"])) or existing["expense_date"]
                    category = str(body.get("category", existing["category"])).strip() or existing["category"]
                    invoice_number = str(body.get("invoice_number", existing["invoice_number"])).strip()
                    authorized_by = str(body.get("authorized_by", existing["authorized_by"])).strip()
                    notes = str(body.get("notes", existing["notes"])).strip()
                    status = str(body.get("status", existing["status"]))
                    if status not in ("aguardando_envio", "enviada_zimbra", "lancado_pg_stone", "baixada"):
                        status = existing["status"]

                    sent_at = existing["sent_at"]
                    settled_at = existing["settled_at"]
                    ts = db.now_iso()
                    if status == "aguardando_envio":
                        sent_at = ""
                        settled_at = ""
                    elif status in ("enviada_zimbra", "lancado_pg_stone"):
                        if not sent_at:
                            sent_at = ts
                        settled_at = ""
                    elif status == "baixada":
                        if not sent_at:
                            sent_at = ts
                        if not settled_at:
                            settled_at = ts

                    conn.execute(
                        """
                        UPDATE expenses
                        SET expense_date = ?, description = ?, amount = ?, category = ?,
                            invoice_number = ?, authorized_by = ?, status = ?, sent_at = ?, settled_at = ?, notes = ?
                        WHERE id = ?
                        """,
                        (
                            expense_date,
                            desc,
                            amount,
                            category,
                            invoice_number,
                            authorized_by,
                            status,
                            sent_at,
                            settled_at,
                            notes,
                            exp_id,
                        ),
                    )
                    self.send_json({"ok": True, "badges": db.get_dashboard_badges(conn)})
                    return

                if path.startswith("/api/shortages/"):
                    sh_id = int(path.rsplit("/", 1)[-1])
                    existing = conn.execute("SELECT * FROM shortages WHERE id = ?", (sh_id,)).fetchone()
                    if not existing:
                        self.send_error_json("Falta não encontrada", HTTPStatus.NOT_FOUND)
                        return
                    amount = parse_float(body.get("amount"), existing["amount"])
                    reason_cat = str(body.get("reason_category", existing["reason_category"]))
                    reason = str(body.get("reason", existing["reason"])).strip()
                    status = str(body.get("status", existing["status"]))
                    if status not in ("aberta", "cobrada", "cancelada"):
                        status = existing["status"]
                    settlement_note = str(body.get("settlement_note", existing["settlement_note"])).strip()
                    settled_at = existing["settled_at"]
                    if status == "aberta":
                        settled_at = ""
                    elif not settled_at:
                        settled_at = db.now_iso()

                    conn.execute(
                        """
                        UPDATE shortages
                        SET amount = ?, reason_category = ?, reason = ?, status = ?,
                            settled_at = ?, settlement_note = ?
                        WHERE id = ?
                        """,
                        (amount, reason_cat, reason, status, settled_at, settlement_note, sh_id),
                    )
                    self.send_json({"ok": True, "badges": db.get_dashboard_badges(conn)})
                    return

                if path.startswith("/api/occurrences/"):
                    occ_id = int(path.rsplit("/", 1)[-1])
                    existing = conn.execute("SELECT * FROM occurrences WHERE id = ?", (occ_id,)).fetchone()
                    if not existing:
                        self.send_error_json("Ocorrência não encontrada", HTTPStatus.NOT_FOUND)
                        return
                    amount = parse_float(body.get("amount"), existing["amount"])
                    status = str(body.get("status", existing["status"]))
                    whatsapp_ref = str(body.get("whatsapp_ref", existing["whatsapp_ref"])).strip()
                    notes = str(body.get("notes", existing["notes"])).strip()
                    att_id = body.get("attendant_id", existing["attendant_id"])
                    att_id = int(att_id) if att_id not in (None, "", 0, "0") else None
                    conn.execute(
                        """
                        UPDATE occurrences
                        SET attendant_id = ?, amount = ?, status = ?, whatsapp_ref = ?,
                            notes = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (att_id, amount, status, whatsapp_ref, notes, db.now_iso(), occ_id),
                    )
                    self.send_json({"ok": True, "badges": db.get_dashboard_badges(conn)})
                    return

                self.send_error_json("Rota PUT não encontrada", HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self.send_error_json(f"Erro interno: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            with db.get_conn() as conn:
                if path.startswith("/api/attendants/"):
                    att_id = int(path.rsplit("/", 1)[-1])
                    has_history = conn.execute(
                        """
                        SELECT 1 FROM attendant_closings
                        WHERE attendant_id = ?
                          AND (system_requested != 0 OR loose_cash != 0 OR drops_json != '[]' OR notes != '')
                        LIMIT 1
                        """,
                        (att_id,),
                    ).fetchone()
                    if has_history:
                        conn.execute("UPDATE attendants SET status = 'inativo' WHERE id = ?", (att_id,))
                        self.send_json(
                            {
                                "soft_deleted": True,
                                "message": "Frentista possui histórico e foi movido para Inativo.",
                                "attendants": db.list_attendants(conn),
                            }
                        )
                    else:
                        conn.execute("DELETE FROM attendants WHERE id = ?", (att_id,))
                        self.send_json({"soft_deleted": False, "attendants": db.list_attendants(conn)})
                    return

                if path.startswith("/api/expenses/"):
                    exp_id = int(path.rsplit("/", 1)[-1])
                    conn.execute("DELETE FROM expenses WHERE id = ?", (exp_id,))
                    self.send_json({"ok": True, "badges": db.get_dashboard_badges(conn)})
                    return

                if path.startswith("/api/shortages/"):
                    sh_id = int(path.rsplit("/", 1)[-1])
                    row = conn.execute("SELECT attendant_closing_id FROM shortages WHERE id = ?", (sh_id,)).fetchone()
                    if row and row["attendant_closing_id"]:
                        conn.execute(
                            "UPDATE attendant_closings SET shortage_transferred = 0 WHERE id = ?",
                            (row["attendant_closing_id"],),
                        )
                    conn.execute("DELETE FROM shortages WHERE id = ?", (sh_id,))
                    self.send_json({"ok": True, "badges": db.get_dashboard_badges(conn)})
                    return

                if path.startswith("/api/occurrences/"):
                    occ_id = int(path.rsplit("/", 1)[-1])
                    conn.execute("DELETE FROM occurrences WHERE id = ?", (occ_id,))
                    self.send_json({"ok": True, "badges": db.get_dashboard_badges(conn)})
                    return

                self.send_error_json("Rota DELETE não encontrada", HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self.send_error_json(f"Erro interno: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)


def wait_for_port_release(port: int, timeout: float = 8.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return
            except OSError:
                time.sleep(0.2)


def main() -> None:
    parser = argparse.ArgumentParser(description="Caixa do Posto — Controle Diário de Caixa")
    parser.add_argument("--port", type=int, default=8765, help="Porta preferencial (padrão: 8765)")
    parser.add_argument("--no-browser", action="store_true", help="Não abrir janela do navegador automaticamente")
    parser.add_argument("--wait-pid", type=int, default=0, help="Aguarda encerramento de instância anterior")
    args = parser.parse_args()

    if args.wait_pid > 0:
        wait_for_port_release(args.port, timeout=8.0)

    db.init_db()
    ver = updater.get_local_version_info()["version"]

    # Se já existe uma instância rodando na porta padrão:
    # - mesma versão: apenas abre a janela do app
    # - versão antiga (ex: após atualizar os arquivos): encerra a antiga e sobe a nova
    if not args.no_browser and args.wait_pid == 0:
        running, running_ver = check_existing_instance(args.port)
        if running:
            if running_ver == ver:
                open_app_window(f"http://127.0.0.1:{args.port}")
                return
            request_shutdown_existing(args.port)
            wait_for_port_release(args.port, timeout=6.0)

    port = find_free_port(args.port)
    server = ReusableThreadingHTTPServer(("127.0.0.1", port), CaixaRequestHandler)
    url = f"http://127.0.0.1:{port}"

    safe_print("=" * 56)
    safe_print(f"  CAIXA DO POSTO v{ver} — Sistema de Conferência Diária")
    safe_print(f"  Rodando em: {url}")
    safe_print(f"  Banco de dados: {db.DB_PATH}")
    safe_print("  Pressione Ctrl+C para encerrar.")
    safe_print("=" * 56)

    if not args.no_browser:
        threading.Timer(0.6, open_app_window, args=[url]).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        safe_print("\nEncerrando Caixa do Posto...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
