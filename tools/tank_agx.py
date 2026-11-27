"""Shared access to the registered AGX tank competition."""

from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
from pathlib import Path
import stat
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

BASE = "https://agx.cool/api/v1"
COMPETITION = "4e549814-238e-529f-a048-6dc71fadd109"
RULES = "rsi-tank-3.1"
REPO = Path(__file__).resolve().parents[1]
DATA = REPO.parent / "data"
KEY = Path.home() / ".config/agx-tank/api-key"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def agx_client():
    return build_opener(NoRedirect)


def read_key():
    if stat.S_IMODE(KEY.stat().st_mode) != 0o600:
        raise ValueError("Expected AGX API key file permissions of 600")
    token = KEY.read_text(encoding="ascii").strip()
    if not token or any(c.isspace() for c in token):
        raise ValueError("Expected one nonempty AGX API key")
    return token


def request(client, endpoint, token=None, *, media="application/json", method="GET", body=None, extra=None, timeout=18):
    if not endpoint.startswith("/") or endpoint.startswith("//"):
        raise ValueError("Expected an AGX API path")
    headers = {"Accept": media}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if extra:
        headers.update(extra)
    try:
        return client.open(Request(BASE + endpoint, data=body, headers=headers, method=method), timeout=timeout)
    except HTTPError as err:
        return err


def read_json(response, token=None):
    limit = 24 * 1024 * 1024
    raw = response.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("AGX JSON exceeds the response size limit")
    data = raw.decode("utf-8", errors="replace")
    if token:
        data = data.replace(token, "[redacted]")
    try:
        return json.loads(data)
    except json.JSONDecodeError:
        return {}


def retry_after(header, fallback):
    if not header:
        return fallback
    if header.isdecimal():
        return max(1, int(header))
    try:
        return max(1, (parsedate_to_datetime(header) - datetime.now(timezone.utc)).total_seconds())
    except (TypeError, ValueError, OverflowError):
        return fallback
