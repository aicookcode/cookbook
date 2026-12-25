#!/usr/bin/env python3
"""
Upload Playwright + Lighthouse audit outputs (summary.md, report.json, screenshots/)
to Google Drive using the least-privilege `https://www.googleapis.com/auth/drive.file` scope.

No hardcoded Folder IDs are needed: the script locates or creates the root folder
and dated run subfolder automatically, then prunes subfolders older than RETENTION_DAYS.
"""

from __future__ import annotations

import mimetypes
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload

SCOPES = ["https://www.googleapis.com/auth/drive.file"]
TOKEN_URI = "https://oauth2.googleapis.com/token"
FOLDER_MIME = "application/vnd.google-apps.folder"


def build_drive_service():
    client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("GOOGLE_REFRESH_TOKEN", "").strip()
    if not (client_id and client_secret and refresh_token):
        raise RuntimeError(
            "Missing OAuth credentials. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REFRESH_TOKEN."
        )
    creds = Credentials(
        token=None,
        refresh_token=refresh_token,
        token_uri=TOKEN_URI,
        client_id=client_id,
        client_secret=client_secret,
        scopes=SCOPES,
    )
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def escape_q(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


def find_or_create_folder(service, name: str, parent_id: str | None = None) -> str:
    clauses = [
        f"name = '{escape_q(name)}'",
        f"mimeType = '{FOLDER_MIME}'",
        "trashed = false",
    ]
    if parent_id:
        clauses.append(f"'{parent_id}' in parents")
    query = " and ".join(clauses)
    res = service.files().list(q=query, fields="files(id, name)", pageSize=10).execute()
    files = res.get("files", [])
    if files:
        return files[0]["id"]

    meta: dict = {"name": name, "mimeType": FOLDER_MIME}
    if parent_id:
        meta["parents"] = [parent_id]
    created = service.files().create(body=meta, fields="id").execute()
    return created["id"]


def upload_directory(service, local_dir: Path, parent_folder_id: str) -> int:
    count = 0
    folder_cache: dict[Path, str] = {local_dir: parent_folder_id}

    for path in sorted(local_dir.rglob("*")):
        if path.is_dir():
            rel_parent = path.parent
            pid = folder_cache[rel_parent]
            folder_cache[path] = find_or_create_folder(service, path.name, pid)
            continue

        pid = folder_cache[path.parent]
        mime_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        media = MediaFileUpload(str(path), mimetype=mime_type, resumable=False)
        service.files().create(
            body={"name": path.name, "parents": [pid]},
            media_body=media,
            fields="id",
        ).execute()
        count += 1
    return count


def prune_old_subfolders(service, root_id: str, retention_days: int) -> int:
    cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
    query = f"'{root_id}' in parents and mimeType = '{FOLDER_MIME}' and trashed = false"
    res = service.files().list(
        q=query,
        fields="files(id, name, createdTime)",
        pageSize=100,
    ).execute()

    removed = 0
    for item in res.get("files", []):
        created_raw = item.get("createdTime", "")
        if not created_raw:
            continue
        created_dt = datetime.fromisoformat(created_raw.replace("Z", "+00:00"))
        if created_dt < cutoff:
            service.files().update(fileId=item["id"], body={"trashed": True}).execute()
            print(f"[prune] Trashed expired folder: {item['name']} ({created_raw})")
            removed += 1
    return removed


def main() -> int:
    out_dir = Path(os.environ.get("AUDIT_OUT_DIR", "audit/out"))
    if not out_dir.exists():
        print(f"[warn] Output directory does not exist: {out_dir}")
        return 0

    root_name = os.environ.get("DRIVE_ROOT_FOLDER_NAME", "网站全站体检报告")
    mode = os.environ.get("AUDIT_MODE", "daily")
    run_id = os.environ.get("GITHUB_RUN_ID", "local")
    retention_days = int(os.environ.get("RETENTION_DAYS", "7"))

    date_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    run_folder_name = f"{date_str}_{mode}_{run_id}"

    service = build_drive_service()
    root_id = find_or_create_folder(service, root_name)
    run_id_folder = find_or_create_folder(service, run_folder_name, root_id)

    uploaded = upload_directory(service, out_dir, run_id_folder)
    pruned = prune_old_subfolders(service, root_id, retention_days)
    print(f"[done] Uploaded {uploaded} file(s) to '{root_name}/{run_folder_name}'. Pruned {pruned} old folder(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
