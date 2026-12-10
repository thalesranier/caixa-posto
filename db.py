"""Camada de persistência SQLite para o sistema Caixa do Posto."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "caixa_posto.db"

DENOMINATIONS = [
    ("200", "R$ 200", 200.0, "cedula", "/caixa_assets/cedula_200.png"),
    ("100", "R$ 100", 100.0, "cedula", "/caixa_assets/cedula_100.png"),
    ("50", "R$ 50", 50.0, "cedula", "/caixa_assets/cedula_50.png"),
    ("20", "R$ 20", 20.0, "cedula", "/caixa_assets/cedula_20.png"),
    ("10", "R$ 10", 10.0, "cedula", "/caixa_assets/cedula_10.png"),
    ("5", "R$ 5", 5.0, "cedula", "/caixa_assets/cedula_5.png"),
    ("2", "R$ 2", 2.0, "cedula", "/caixa_assets/cedula_2.png"),
    ("1", "R$ 1,00", 1.0, "moeda", "/caixa_assets/moeda_1.svg"),
    ("0.50", "R$ 0,50", 0.50, "moeda", "/caixa_assets/moeda_050.svg"),
    ("0.25", "R$ 0,25", 0.25, "moeda", "/caixa_assets/moeda_025.svg"),
    ("0.10", "R$ 0,10", 0.10, "moeda", "/caixa_assets/moeda_010.svg"),
    ("0.05", "R$ 0,05", 0.05, "moeda", "/caixa_assets/moeda_005.svg"),
]

DENOM_VALUE_MAP = {k: v for k, _, v, _, _ in DENOMINATIONS}
DENOM_KIND_MAP = {k: kind for k, _, _, kind, _ in DENOMINATIONS}


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def today_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def calc_denominations_total(denoms: dict[str, Any] | None, kind_filter: str | None = None) -> float:
    if not denoms or not isinstance(denoms, dict):
        return 0.0
    total = 0.0
    for key, val in DENOM_VALUE_MAP.items():
        if kind_filter and DENOM_KIND_MAP.get(key) != kind_filter:
            continue
        try:
            qty = int(denoms.get(key, 0) or 0)
        except (TypeError, ValueError):
            qty = 0
        if qty > 0:
            total += qty * val
    return round(total, 2)


def calc_drops_total(drops: list[dict[str, Any]] | None) -> float:
    if not drops or not isinstance(drops, list):
        return 0.0
    total = 0.0
    for item in drops:
        try:
            amt = float(item.get("amount", 0) or 0)
        except (TypeError, ValueError):
            amt = 0.0
        total += amt
    return round(total, 2)


def safe_json_loads(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return fallback


@contextmanager
def get_conn():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS attendants (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                shift TEXT NOT NULL DEFAULT 'manha',
                status TEXT NOT NULL DEFAULT 'ativo',
                display_order INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                active_from TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS daily_closings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                closing_date TEXT NOT NULL,
                period TEXT NOT NULL DEFAULT 'manha',
                system_cash_requested REAL NOT NULL DEFAULT 0,
                change_fund REAL NOT NULL DEFAULT 250,
                denominations_json TEXT NOT NULL DEFAULT '{}',
                sealed_bags_json TEXT NOT NULL DEFAULT '[]',
                supplies_amount REAL NOT NULL DEFAULT 0,
                extra_shortage_manual REAL NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'aberto',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(closing_date, period)
            );

            CREATE TABLE IF NOT EXISTS attendant_closings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                closing_id INTEGER NOT NULL,
                attendant_id INTEGER NOT NULL,
                system_requested REAL NOT NULL DEFAULT 0,
                drops_json TEXT NOT NULL DEFAULT '[]',
                denominations_json TEXT NOT NULL DEFAULT '{}',
                loose_cash REAL NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                shortage_transferred INTEGER NOT NULL DEFAULT 0,
                snapshot_name TEXT NOT NULL DEFAULT '',
                snapshot_shift TEXT NOT NULL DEFAULT '',
                absence_type TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL,
                UNIQUE(closing_id, attendant_id),
                FOREIGN KEY (closing_id) REFERENCES daily_closings(id) ON DELETE CASCADE,
                FOREIGN KEY (attendant_id) REFERENCES attendants(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                expense_date TEXT NOT NULL,
                description TEXT NOT NULL,
                amount REAL NOT NULL,
                category TEXT NOT NULL DEFAULT 'Operacional',
                invoice_number TEXT NOT NULL DEFAULT '',
                authorized_by TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'aguardando_envio',
                sent_at TEXT NOT NULL DEFAULT '',
                settled_at TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS shortages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                shortage_date TEXT NOT NULL,
                attendant_id INTEGER,
                attendant_closing_id INTEGER,
                origin TEXT NOT NULL DEFAULT 'frentista',
                amount REAL NOT NULL,
                reason_category TEXT NOT NULL DEFAULT 'impericia',
                reason TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'aberta',
                settled_at TEXT NOT NULL DEFAULT '',
                settlement_note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (attendant_id) REFERENCES attendants(id) ON DELETE SET NULL,
                FOREIGN KEY (attendant_closing_id) REFERENCES attendant_closings(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS occurrences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                occurrence_date TEXT NOT NULL,
                closing_id INTEGER,
                attendant_id INTEGER,
                kind TEXT NOT NULL,
                amount REAL NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                whatsapp_ref TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (closing_id) REFERENCES daily_closings(id) ON DELETE SET NULL,
                FOREIGN KEY (attendant_id) REFERENCES attendants(id) ON DELETE SET NULL
            );
            """
        )

        # Configurações padrão
        default_settings = {
            "station_name": "Posto — Controle de Caixa",
            "default_change_fund": "250.00",
            "whatsapp_pix_marker": "",
            "whatsapp_pix_marker_updated": "",
            "a4_layout": "auto",
            "first_run_banner": "1",
        }
        for k, v in default_settings.items():
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                (k, v),
            )

        # Migrações incrementais de colunas para bancos existentes
        ensure_column(conn, "attendants", "active_from", "TEXT NOT NULL DEFAULT ''")
        ensure_column(conn, "attendant_closings", "snapshot_name", "TEXT NOT NULL DEFAULT ''")
        ensure_column(conn, "attendant_closings", "snapshot_shift", "TEXT NOT NULL DEFAULT ''")
        ensure_column(conn, "attendant_closings", "absence_type", "TEXT NOT NULL DEFAULT ''")
        ensure_column(conn, "expenses", "authorized_by", "TEXT NOT NULL DEFAULT ''")

        # Seed inicial dos 8 frentistas ativos + 1 novato intermediário
        count = conn.execute("SELECT COUNT(*) FROM attendants").fetchone()[0]
        if count == 0:
            ts = now_iso()
            initial_team = [
                ("Frentista 1 (Manhã)", "manha", "ativo", 1, "", "2000-01-01"),
                ("Frentista 2 (Manhã)", "manha", "ativo", 2, "", "2000-01-01"),
                ("Frentista 3 (Manhã)", "manha", "ativo", 3, "", "2000-01-01"),
                ("Frentista 4 (Manhã)", "manha", "ativo", 4, "", "2000-01-01"),
                ("Frentista 5 (Tarde)", "tarde", "ativo", 5, "", "2000-01-01"),
                ("Frentista 6 (Tarde)", "tarde", "ativo", 6, "", "2000-01-01"),
                ("Frentista 7 (Tarde)", "tarde", "ativo", 7, "", "2000-01-01"),
                ("Frentista 8 (Tarde)", "tarde", "ativo", 8, "", "2000-01-01"),
                ("Frentista 9 (Novato)", "intermediario", "treinamento", 9, "Em treinamento — ativar caixa quando começar a operar", ""),
            ]
            conn.executemany(
                """
                INSERT INTO attendants (name, shift, status, display_order, notes, active_from, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [(n, s, st, order, notes, af, ts) for n, s, st, order, notes, af in initial_team],
            )

        # Preencher active_from retroativo para frentistas já ativos antes da v1.2.0
        conn.execute(
            "UPDATE attendants SET active_from = '2000-01-01' WHERE status = 'ativo' AND active_from = ''"
        )
        # Congelar snapshot_name/snapshot_shift nos attendant_closings existentes que ainda não tinham snapshot
        conn.execute(
            """
            UPDATE attendant_closings
            SET snapshot_name = COALESCE((SELECT a.name FROM attendants a WHERE a.id = attendant_closings.attendant_id), ''),
                snapshot_shift = COALESCE((SELECT a.shift FROM attendants a WHERE a.id = attendant_closings.attendant_id), '')
            WHERE snapshot_name = '' OR snapshot_shift = ''
            """
        )

        # Migração segura: unificar eventuais fechamentos antigos (manha/tarde) em 1 único por data ('dia')
        migrate_closings_to_single_per_day(conn)


def ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def migrate_closings_to_single_per_day(conn: sqlite3.Connection) -> None:
    """Garante 1 único fechamento por data (period='dia') e 1 único caixa por frentista/dia."""
    dates = [
        r["closing_date"]
        for r in conn.execute(
            "SELECT DISTINCT closing_date FROM daily_closings WHERE period != 'dia'"
        ).fetchall()
    ]
    if not dates:
        return

    ts = now_iso()
    for cdate in dates:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM daily_closings
                WHERE closing_date = ?
                ORDER BY CASE period WHEN 'dia' THEN 0 WHEN 'manha' THEN 1 ELSE 2 END, id ASC
                """,
                (cdate,),
            ).fetchall()
        ]
        if not rows:
            continue

        master = next((r for r in rows if r["period"] == "dia"), None)
        if master is None:
            master = rows[0]
            conn.execute(
                "UPDATE daily_closings SET period = 'dia', updated_at = ? WHERE id = ?",
                (ts, master["id"]),
            )
        master_id = master["id"]

        for other in rows:
            if other["id"] == master_id:
                continue
            other_id = other["id"]

            if float(master["system_cash_requested"] or 0) == 0 and float(other["system_cash_requested"] or 0) != 0:
                conn.execute(
                    """
                    UPDATE daily_closings
                    SET system_cash_requested = ?, change_fund = ?, denominations_json = ?,
                        sealed_bags_json = ?, supplies_amount = ?, extra_shortage_manual = ?,
                        notes = CASE WHEN notes = '' THEN ? ELSE notes END, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        other["system_cash_requested"],
                        other["change_fund"],
                        other["denominations_json"],
                        other["sealed_bags_json"],
                        other["supplies_amount"],
                        other["extra_shortage_manual"],
                        other["notes"],
                        ts,
                        master_id,
                    ),
                )
                master["system_cash_requested"] = other["system_cash_requested"]

            conn.execute(
                "UPDATE occurrences SET closing_id = ? WHERE closing_id = ?",
                (master_id, other_id),
            )

            other_acs = conn.execute(
                "SELECT * FROM attendant_closings WHERE closing_id = ?",
                (other_id,),
            ).fetchall()
            for oac in other_acs:
                oac_d = dict(oac)
                oac_has_data = (
                    float(oac_d["system_requested"] or 0) != 0
                    or float(oac_d["loose_cash"] or 0) != 0
                    or (oac_d["drops_json"] or "[]") != "[]"
                    or (oac_d["denominations_json"] or "{}") != "{}"
                    or (oac_d["notes"] or "") != ""
                )
                existing = conn.execute(
                    "SELECT * FROM attendant_closings WHERE closing_id = ? AND attendant_id = ?",
                    (master_id, oac_d["attendant_id"]),
                ).fetchone()

                if existing is None:
                    conn.execute(
                        "UPDATE attendant_closings SET closing_id = ? WHERE id = ?",
                        (master_id, oac_d["id"]),
                    )
                else:
                    ex_d = dict(existing)
                    ex_has_data = (
                        float(ex_d["system_requested"] or 0) != 0
                        or float(ex_d["loose_cash"] or 0) != 0
                        or (ex_d["drops_json"] or "[]") != "[]"
                        or (ex_d["denominations_json"] or "{}") != "{}"
                        or (ex_d["notes"] or "") != ""
                    )
                    if oac_has_data and not ex_has_data:
                        conn.execute(
                            """
                            UPDATE attendant_closings
                            SET system_requested = ?, drops_json = ?, denominations_json = ?,
                                loose_cash = ?, notes = ?, shortage_transferred = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (
                                oac_d["system_requested"],
                                oac_d["drops_json"],
                                oac_d["denominations_json"],
                                oac_d["loose_cash"],
                                oac_d["notes"],
                                oac_d["shortage_transferred"],
                                ts,
                                ex_d["id"],
                            ),
                        )
                        conn.execute(
                            "UPDATE shortages SET attendant_closing_id = ? WHERE attendant_closing_id = ?",
                            (ex_d["id"], oac_d["id"]),
                        )

            conn.execute("DELETE FROM daily_closings WHERE id = ?", (other_id,))


def get_settings(conn: sqlite3.Connection) -> dict[str, str]:
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    return {r["key"]: r["value"] for r in rows}


def update_settings(conn: sqlite3.Connection, updates: dict[str, Any]) -> dict[str, str]:
    for k, v in updates.items():
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (str(k), str(v)),
        )
    return get_settings(conn)


def list_attendants(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT id, name, shift, status, display_order, notes, active_from, created_at
        FROM attendants
        ORDER BY
            CASE status WHEN 'ativo' THEN 0 WHEN 'treinamento' THEN 1 ELSE 2 END,
            display_order ASC,
            id ASC
        """
    ).fetchall()
    return [dict(r) for r in rows]


def get_or_create_closing(conn: sqlite3.Connection, closing_date: str, period: str = "dia") -> dict[str, Any]:
    # Regra do posto: 1 único fechamento por data e 1 único caixa por frentista naquele dia
    period = "dia"

    row = conn.execute(
        "SELECT * FROM daily_closings WHERE closing_date = ? AND period = 'dia'",
        (closing_date,),
    ).fetchone()

    if row is None:
        settings = get_settings(conn)
        default_fund = float(settings.get("default_change_fund", "250.00") or 250.0)
        ts = now_iso()
        cur = conn.execute(
            """
            INSERT INTO daily_closings (
                closing_date, period, system_cash_requested, change_fund,
                denominations_json, sealed_bags_json, supplies_amount,
                extra_shortage_manual, notes, status, created_at, updated_at
            ) VALUES (?, 'dia', 0, ?, '{}', '[]', 0, 0, '', 'aberto', ?, ?)
            """,
            (closing_date, default_fund, ts, ts),
        )
        closing_id = cur.lastrowid
        row = conn.execute("SELECT * FROM daily_closings WHERE id = ?", (closing_id,)).fetchone()

    return build_closing_payload(conn, dict(row))


def build_closing_payload(conn: sqlite3.Connection, closing: dict[str, Any]) -> dict[str, Any]:
    closing_id = closing["id"]
    closing_date = closing["closing_date"]
    today = today_iso()

    # Garantir caixa somente para frentistas ativos cuja data active_from <= closing_date
    # (novos frentistas contratados/ativados em data posterior NÃO aparecem em datas anteriores)
    active_attendants = conn.execute(
        """
        SELECT id, name, shift FROM attendants
        WHERE status = 'ativo'
          AND (active_from = '' OR active_from <= ?)
        ORDER BY display_order ASC, id ASC
        """,
        (closing_date,),
    ).fetchall()
    ts = now_iso()
    for att in active_attendants:
        conn.execute(
            """
            INSERT OR IGNORE INTO attendant_closings (
                closing_id, attendant_id, system_requested, drops_json,
                denominations_json, loose_cash, notes, shortage_transferred,
                snapshot_name, snapshot_shift, absence_type, updated_at
            ) VALUES (?, ?, 0, '[]', '{}', 0, '', 0, ?, ?, '', ?)
            """,
            (closing_id, att["id"], att["name"], att["shift"], ts),
        )

    # Buscar todos os attendant_closings válidos para esta data preservando snapshot histórico de nome/turno
    if closing_date < today:
        ac_rows = conn.execute(
            """
            SELECT ac.*,
                   COALESCE(NULLIF(ac.snapshot_name, ''), a.name) AS attendant_name,
                   COALESCE(NULLIF(ac.snapshot_shift, ''), a.shift) AS attendant_shift,
                   a.status AS attendant_status, a.display_order, a.active_from
            FROM attendant_closings ac
            JOIN attendants a ON a.id = ac.attendant_id
            WHERE ac.closing_id = ?
              AND (
                  (a.active_from = '' OR a.active_from <= ?)
                  OR ac.system_requested != 0
                  OR ac.loose_cash != 0
                  OR ac.drops_json != '[]'
                  OR ac.denominations_json != '{}'
                  OR ac.notes != ''
                  OR ac.absence_type != ''
              )
            ORDER BY a.display_order ASC, a.id ASC
            """,
            (closing_id, closing_date),
        ).fetchall()
    else:
        ac_rows = conn.execute(
            """
            SELECT ac.*,
                   COALESCE(NULLIF(ac.snapshot_name, ''), a.name) AS attendant_name,
                   COALESCE(NULLIF(ac.snapshot_shift, ''), a.shift) AS attendant_shift,
                   a.status AS attendant_status, a.display_order, a.active_from
            FROM attendant_closings ac
            JOIN attendants a ON a.id = ac.attendant_id
            WHERE ac.closing_id = ?
              AND (
                  (a.status = 'ativo' AND (a.active_from = '' OR a.active_from <= ?))
                  OR ac.system_requested != 0
                  OR ac.loose_cash != 0
                  OR ac.drops_json != '[]'
                  OR ac.denominations_json != '{}'
                  OR ac.notes != ''
                  OR ac.absence_type != ''
              )
            ORDER BY a.display_order ASC, a.id ASC
            """,
            (closing_id, closing_date),
        ).fetchall()

    # Ocorrências vinculadas a este fechamento ou data
    occ_rows = conn.execute(
        """
        SELECT o.*, a.name AS attendant_name
        FROM occurrences o
        LEFT JOIN attendants a ON a.id = o.attendant_id
        WHERE o.closing_id = ? OR (o.closing_id IS NULL AND o.occurrence_date = ?)
        ORDER BY o.id DESC
        """,
        (closing_id, closing_date),
    ).fetchall()
    occurrences = [dict(r) for r in occ_rows]

    # Faltas vinculadas aos attendant_closings deste fechamento
    linked_shortages = conn.execute(
        """
        SELECT id, attendant_closing_id, amount, status, reason, reason_category
        FROM shortages
        WHERE attendant_closing_id IN (
            SELECT id FROM attendant_closings WHERE closing_id = ?
        )
        """,
        (closing_id,),
    ).fetchall()
    shortage_by_ac: dict[int, dict[str, Any]] = {}
    for s in linked_shortages:
        if s["attendant_closing_id"]:
            shortage_by_ac[s["attendant_closing_id"]] = dict(s)

    attendant_boxes: list[dict[str, Any]] = []
    sum_attendants_requested = 0.0
    sum_attendants_delivered = 0.0
    sum_attendants_shortage = 0.0
    sum_attendants_surplus = 0.0
    absent_boxes = 0

    for r in ac_rows:
        item = dict(r)
        absence_type = str(item.get("absence_type") or "").strip().lower()
        if absence_type not in ("folga", "atestado"):
            absence_type = ""
        item["absence_type"] = absence_type

        drops = safe_json_loads(item["drops_json"], [])
        denoms = safe_json_loads(item["denominations_json"], {})
        drops_total = calc_drops_total(drops)
        denoms_total = calc_denominations_total(denoms)
        loose_cash = round(float(item["loose_cash"] or 0), 2)
        total_delivered = round(drops_total + denoms_total + loose_cash, 2)
        system_req = round(float(item["system_requested"] or 0), 2)
        diff = round(total_delivered - system_req, 2)

        # Ocorrências deste frentista neste fechamento
        att_occs = [o for o in occurrences if o["attendant_id"] == item["attendant_id"]]
        resolved_occurrences = round(
            sum(
                float(o["amount"] or 0)
                for o in att_occs
                if (o["kind"] == "pix_cnpj" and o["status"] == "whatsapp_lancado")
                or (o["kind"] == "premmia" and o["status"] == "concluida")
            ),
            2,
        )
        pending_justified = round(
            sum(
                float(o["amount"] or 0)
                for o in att_occs
                if (o["kind"] == "pix_cnpj" and o["status"] in ("whatsapp_pendente", "sem_comprovante"))
                or (o["kind"] == "premmia" and o["status"] in ("aguardando_portal", "solicitada_troca"))
            ),
            2,
        )

        # Pix lançado no EMSYS e Premmia com troca de moedas concluída descontam automaticamente da falta do frentista
        diff = round(total_delivered + resolved_occurrences - system_req, 2)

        # Diferença após pendências justificadas ainda em aberto (se estiver faltando)
        unexplained_diff = round(diff + pending_justified, 2) if diff < 0 else diff

        if absence_type in ("folga", "atestado"):
            # Caixa retido por FOLGA ou ATESTADO: não contabilizado nos totais da pista
            status_label = absence_type
            absent_boxes += 1
        else:
            if diff < -0.005:
                status_label = "falta"
                sum_attendants_shortage += abs(diff)
            elif diff > 0.005:
                status_label = "sobra"
                sum_attendants_surplus += diff
            elif system_req == 0 and total_delivered == 0 and resolved_occurrences == 0:
                status_label = "vazio"
            else:
                status_label = "bateu"

            sum_attendants_requested += system_req
            sum_attendants_delivered += total_delivered

        item["drops"] = drops
        item["denominations"] = denoms
        item["drops_total"] = drops_total
        item["denominations_total"] = denoms_total
        item["total_delivered"] = total_delivered
        item["resolved_occurrences"] = resolved_occurrences
        item["difference"] = diff
        item["pending_justified"] = pending_justified
        item["unexplained_diff"] = unexplained_diff
        item["box_status"] = status_label
        item["occurrences"] = att_occs
        item["linked_shortage"] = shortage_by_ac.get(item["id"])
        attendant_boxes.append(item)

    # Cálculos do Caixa Geral do Gerente
    mgr_denoms = safe_json_loads(closing["denominations_json"], {})
    mgr_bags = safe_json_loads(closing["sealed_bags_json"], [])
    cash_from_bills = calc_denominations_total(mgr_denoms, kind_filter="cedula")
    cash_from_coins = calc_denominations_total(mgr_denoms, kind_filter="moeda")
    cash_from_denoms = round(cash_from_bills + cash_from_coins, 2)
    cash_from_bags = calc_drops_total(mgr_bags)
    dinheiro_cedulas_malotes = round(cash_from_bills + cash_from_bags, 2)
    change_fund = round(float(closing["change_fund"] or 0), 2)
    total_especie = round(dinheiro_cedulas_malotes + cash_from_coins + change_fund, 2)
    deposit_available = round(dinheiro_cedulas_malotes + cash_from_coins, 2)

    # Despesas pendentes globais (não baixadas pelo financeiro)
    pending_expenses_total = round(
        float(
            conn.execute(
                "SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE status != 'baixada'"
            ).fetchone()[0]
        ),
        2,
    )

    # Faltas de caixa abertas globais (herdadas de frentistas + próprias do gerente)
    open_shortages_total = round(
        float(
            conn.execute(
                "SELECT COALESCE(SUM(amount), 0) FROM shortages WHERE status = 'aberta'"
            ).fetchone()[0]
        ),
        2,
    )

    extra_shortage = round(float(closing["extra_shortage_manual"] or 0), 2)
    total_shortage_for_summary = round(open_shortages_total + extra_shortage, 2)

    # Fórmula oficial do gerente:
    # Caixa Físico = Dinheiro (cédulas + malotes) + Moedas + Troco + Despesas + Falta de Caixa
    physical_cash_total = round(
        dinheiro_cedulas_malotes + cash_from_coins + change_fund + pending_expenses_total + total_shortage_for_summary,
        2,
    )
    system_cash_req = round(float(closing["system_cash_requested"] or 0), 2)
    manager_diff = round(physical_cash_total - system_cash_req, 2)

    closing["denominations"] = mgr_denoms
    closing["sealed_bags"] = mgr_bags
    closing["attendant_boxes"] = attendant_boxes
    closing["occurrences"] = occurrences
    closing["summary"] = {
        "cash_from_bills": cash_from_bills,
        "cash_from_coins": cash_from_coins,
        "cash_from_denoms": cash_from_denoms,
        "cash_from_bags": cash_from_bags,
        "dinheiro": dinheiro_cedulas_malotes,
        "moedas": cash_from_coins,
        "troco": change_fund,
        "total_especie": total_especie,
        "change_fund": change_fund,
        "deposit_available": deposit_available,
        "despesas": pending_expenses_total,
        "faltas_abertas": open_shortages_total,
        "falta_manual": extra_shortage,
        "falta_de_caixa": total_shortage_for_summary,
        "caixa_fisico": physical_cash_total,
        "caixa_sistema": system_cash_req,
        "diferenca": manager_diff,
        "attendants_requested": round(sum_attendants_requested, 2),
        "attendants_delivered": round(sum_attendants_delivered, 2),
        "attendants_shortage": round(sum_attendants_shortage, 2),
        "attendants_surplus": round(sum_attendants_surplus, 2),
        "total_boxes": len(attendant_boxes) - absent_boxes,
        "all_boxes": len(attendant_boxes),
        "absent_boxes": absent_boxes,
        "filled_boxes": sum(
            1 for b in attendant_boxes if b["box_status"] not in ("vazio", "folga", "atestado")
        ),
    }
    return closing


def get_dashboard_badges(conn: sqlite3.Connection) -> dict[str, int]:
    pending_expenses = conn.execute(
        "SELECT COUNT(*) FROM expenses WHERE status != 'baixada'"
    ).fetchone()[0]
    open_shortages = conn.execute(
        "SELECT COUNT(*) FROM shortages WHERE status = 'aberta'"
    ).fetchone()[0]
    pending_occurrences = conn.execute(
        """
        SELECT COUNT(*) FROM occurrences
        WHERE (kind = 'pix_cnpj' AND status != 'whatsapp_lancado')
           OR (kind = 'premmia' AND status != 'concluida')
        """
    ).fetchone()[0]
    return {
        "pending_expenses": pending_expenses,
        "open_shortages": open_shortages,
        "pending_occurrences": pending_occurrences,
    }
