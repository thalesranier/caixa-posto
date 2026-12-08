"""Sistema de atualização automática via GitHub (100% biblioteca padrão Python).

Consulta o repositório público no GitHub, faz backup automático de data/caixa_posto.db
antes de aplicar qualquer mudança e preserva integralmente a pasta data/ e .git/.
"""

from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any

import db

BASE_DIR = Path(__file__).resolve().parent
VERSION_FILE = BASE_DIR / "version.json"

GITHUB_OWNER = "thalesranier"
GITHUB_REPO = "caixa-posto"
GITHUB_BRANCH = "main"

DEFAULT_VERSION_URL = (
    f"https://raw.githubusercontent.com/{GITHUB_OWNER}/{GITHUB_REPO}/{GITHUB_BRANCH}/version.json"
)
DEFAULT_ZIP_URL = (
    f"https://github.com/{GITHUB_OWNER}/{GITHUB_REPO}/archive/refs/heads/{GITHUB_BRANCH}.zip"
)

# Diretórios e arquivos que NUNCA podem ser sobrescritos ou apagados por um update
PROTECTED_TOP_LEVEL = {"data", ".git", "__pycache__", ".venv", "venv"}
REQUIRED_FILES_IN_ZIP = ("app.py", "db.py", "version.json", "static/index.html")


def parse_version(version_str: str) -> tuple[int, ...]:
    parts: list[int] = []
    clean = str(version_str or "0.0.0").strip().lstrip("vV")
    for token in clean.split("."):
        digits = "".join(ch for ch in token if ch.isdigit())
        parts.append(int(digits) if digits else 0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)


def get_local_version_info() -> dict[str, str]:
    fallback = {"version": "1.0.0", "released_at": "", "notes": ""}
    if not VERSION_FILE.is_file():
        return fallback
    try:
        data = json.loads(VERSION_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {
                "version": str(data.get("version", "1.0.0")).strip() or "1.0.0",
                "released_at": str(data.get("released_at", "")).strip(),
                "notes": str(data.get("notes", "")).strip(),
            }
    except (OSError, json.JSONDecodeError):
        pass
    return fallback


def check_for_updates(
    version_url: str | None = None,
    timeout: float = 6.0,
) -> dict[str, Any]:
    local_info = get_local_version_info()
    current_ver = local_info["version"]
    url = version_url or os.environ.get("CAIXA_UPDATE_VERSION_URL") or DEFAULT_VERSION_URL
    sep = "&" if "?" in url else "?"
    nocache_url = f"{url}{sep}t={int(time.time())}"

    req = urllib.request.Request(
        nocache_url,
        headers={
            "User-Agent": f"CaixaPosto/{current_ver}",
            "Cache-Control": "no-cache",
            "Pragma": "no-cache",
        },
    )

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                return {
                    "ok": False,
                    "offline": False,
                    "current_version": current_ver,
                    "latest_version": current_ver,
                    "update_available": False,
                    "error": f"GitHub respondeu HTTP {resp.status}",
                }
            remote = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, OSError):
        return {
            "ok": False,
            "offline": True,
            "current_version": current_ver,
            "latest_version": current_ver,
            "update_available": False,
            "error": "Sem conexão com o GitHub no momento (modo offline).",
        }
    except (ValueError, json.JSONDecodeError) as exc:
        return {
            "ok": False,
            "offline": False,
            "current_version": current_ver,
            "latest_version": current_ver,
            "update_available": False,
            "error": f"Arquivo version.json remoto inválido: {exc}",
        }

    latest_ver = str(remote.get("version", current_ver)).strip() or current_ver
    update_available = parse_version(latest_ver) > parse_version(current_ver)

    return {
        "ok": True,
        "offline": False,
        "current_version": current_ver,
        "latest_version": latest_ver,
        "update_available": update_available,
        "released_at": str(remote.get("released_at", "")).strip(),
        "notes": str(remote.get("notes", "")).strip(),
        "checked_at": datetime.now().strftime("%H:%M:%S"),
    }


def backup_database(current_version: str) -> str:
    """Cria cópia de segurança do banco SQLite em data/backups/ antes do update."""
    if not db.DB_PATH.exists():
        return ""
    backups_dir = db.DATA_DIR / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    safe_ver = "".join(ch if ch.isalnum() or ch in ".-_" else "_" for ch in current_version)
    dest = backups_dir / f"caixa_posto_pre_v{safe_ver}_{stamp}.db"
    shutil.copy2(db.DB_PATH, dest)

    # Mantém os 15 backups automáticos mais recentes para não acumular lixo
    existing = sorted(backups_dir.glob("caixa_posto_pre_*.db"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old_file in existing[15:]:
        try:
            old_file.unlink()
        except OSError:
            pass
    return str(dest)


def _find_extracted_root(extract_dir: Path) -> Path:
    entries = [p for p in extract_dir.iterdir() if not p.name.startswith(".")]
    if len(entries) == 1 and entries[0].is_dir():
        return entries[0]
    return extract_dir


def apply_update(
    zip_url: str | None = None,
    target_dir: Path | None = None,
    timeout: float = 30.0,
) -> dict[str, Any]:
    """Faz backup do banco, baixa o ZIP atualizado do GitHub e aplica os arquivos."""
    dest_dir = (target_dir or BASE_DIR).resolve()
    local_info = get_local_version_info()
    backup_path = backup_database(local_info["version"])

    url = zip_url or os.environ.get("CAIXA_UPDATE_ZIP_URL") or DEFAULT_ZIP_URL
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": f"CaixaPosto/{local_info['version']}",
            "Cache-Control": "no-cache",
        },
    )

    tmp_root = Path(tempfile.mkdtemp(prefix="caixa_update_"))
    try:
        zip_path = tmp_root / "update.zip"
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                raise RuntimeError(f"Falha ao baixar atualização (HTTP {resp.status})")
            with zip_path.open("wb") as fh:
                shutil.copyfileobj(resp, fh)

        extract_dir = tmp_root / "extracted"
        extract_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(extract_dir)

        src_root = _find_extracted_root(extract_dir)

        # Validação básica de integridade do pacote antes de sobrescrever qualquer arquivo
        for req_rel in REQUIRED_FILES_IN_ZIP:
            if not (src_root / req_rel).is_file():
                raise RuntimeError(f"Pacote de atualização incompleto (faltando {req_rel})")

        updated_files: list[str] = []
        for src_path in src_root.rglob("*"):
            rel = src_path.relative_to(src_root)
            if not rel.parts:
                continue
            top = rel.parts[0]
            if top in PROTECTED_TOP_LEVEL:
                continue
            if "__pycache__" in rel.parts or src_path.suffix in (".pyc", ".pyo", ".db"):
                continue

            out_path = dest_dir / rel
            if src_path.is_dir():
                out_path.mkdir(parents=True, exist_ok=True)
            else:
                out_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_path, out_path)
                updated_files.append(str(rel).replace("\\", "/"))

        # Lê a nova versão aplicada
        new_version = local_info["version"]
        new_ver_file = dest_dir / "version.json"
        if new_ver_file.is_file():
            try:
                new_data = json.loads(new_ver_file.read_text(encoding="utf-8"))
                new_version = str(new_data.get("version", new_version)).strip() or new_version
            except (OSError, json.JSONDecodeError):
                pass

        return {
            "ok": True,
            "previous_version": local_info["version"],
            "new_version": new_version,
            "backup_path": backup_path,
            "updated_files_count": len(updated_files),
        }
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


def spawn_restarted_server(port: int, current_pid: int) -> None:
    """Inicia uma nova instância do app.py na mesma porta (aguardando o PID atual sair)."""
    app_script = str(BASE_DIR / "app.py")
    cmd = [
        sys.executable,
        app_script,
        "--port",
        str(port),
        "--no-browser",
        "--wait-pid",
        str(current_pid),
    ]
    popen_kwargs: dict[str, Any] = {
        "cwd": str(BASE_DIR),
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "stdin": subprocess.DEVNULL,
    }
    if platform.system().lower() == "windows":
        popen_kwargs["creationflags"] = (
            getattr(subprocess, "CREATE_NO_WINDOW", 0)
            | getattr(subprocess, "DETACHED_PROCESS", 0)
        )
    else:
        popen_kwargs["start_new_session"] = True

    subprocess.Popen(cmd, **popen_kwargs)
