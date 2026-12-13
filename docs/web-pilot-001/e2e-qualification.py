#!/usr/bin/env python3
"""
Reproducible End-to-End Chrome + PostgreSQL qualification suite for PubRush
(WEB-PILOT-001 / PR #6 + WEB-TIMER-SYNC-001 / PR #8).

Scenarios verified against an isolated local staging stack:
1. Guest geolocation + live marker -> Organizer revocation -> REST 403, WS 1008,
   GPS watch cleared, peer marker expired, localStorage cleared, DB rows removed.
2. Disposable account deletion via /delete-account (Chrome UI) -> peer
   FRIEND_LOCATION_EXPIRED, open WS closed 1008, DB purge, JWT invalidation (401/1008).
3. Stop timer expiry reaching 00:00 on active barathon -> barathon stays started ->
   next-step advances cleanly to stop 2 in Chrome.
4. Optional proxy log JWT redaction check + PostgreSQL zero-GPS column verification.

Required environment variables:
  PUBRUSH_E2E_DB_DSN      PostgreSQL DSN for the isolated staging database
                          (e.g. postgresql://user:pass@127.0.0.1:15434/pubrush_qualif)

Optional environment variables:
  PUBRUSH_E2E_BASE_WEB    Web/proxy base URL (default: http://127.0.0.1:18445)
  PUBRUSH_E2E_API_PATH    API proxy prefix (default: /api-proxy)
  PUBRUSH_E2E_CHROME_PATH Optional Chrome/Chromium executable path
  PUBRUSH_E2E_PROXY_LOG   Optional proxy log file path to verify token redaction
"""

from __future__ import annotations

import base64
import json
import os
import re
import secrets
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Iterable

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # Allows Python 3.9 static/guard tests without Playwright installed
    sync_playwright = None  # type: ignore[assignment]

BASE_WEB = os.environ.get("PUBRUSH_E2E_BASE_WEB", "http://127.0.0.1:18445").rstrip("/")
API_PATH = os.environ.get("PUBRUSH_E2E_API_PATH", "/api-proxy").rstrip("/")
BASE_API = f"{BASE_WEB}{API_PATH}"
DB_DSN = os.environ.get("PUBRUSH_E2E_DB_DSN", "").strip()
CHROME_PATH = os.environ.get("PUBRUSH_E2E_CHROME_PATH", "").strip() or None
PROXY_LOG = os.environ.get("PUBRUSH_E2E_PROXY_LOG", "").strip() or None

EXPECTED_ALEMBIC_REVISION = "d5a4a8f4e671"
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
FORBIDDEN_DB_NAMES = frozenset({"pubrush", "pubrush_prod", "postgres", "template0", "template1"})
DISPOSABLE_DB_TOKENS = ("qualif", "staging", "test", "e2e")

PARSED_WEB = urllib.parse.urlparse(BASE_WEB)
WEB_SCHEME = (PARSED_WEB.scheme or "http").lower()
WEB_HOST = PARSED_WEB.hostname or "127.0.0.1"
WEB_PORT = PARSED_WEB.port or (443 if WEB_SCHEME == "https" else 80)

_ACTIVE_DB_DSN: str | None = None
_SECRET_LOCK = threading.Lock()
_TRACKED_SECRETS: set[str] = set()

_JWT_RE = re.compile(r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
_BEARER_RE = re.compile(
    r"((?:authorization\s*[:=]\s*)?bearer\s+)(?:\"[^\"]*\"|'[^']*'|[^\s\"',;\]}]+)",
    re.IGNORECASE,
)
_QUERY_TOKEN_RE = re.compile(
    r"(\b(?:access_)?token(?:=|%3D))(?:\"[^\"]*\"|'[^']*'|[^&\s\"',;\]}]+)",
    re.IGNORECASE,
)
_JSON_SECRET_RE = re.compile(
    r"""(["']?(?:access_token|refresh_token|token|password|secret)["']?\s*:\s*)(?:"[^"]*"|'[^']*'|[^\s,}\]]+)""",
    re.IGNORECASE,
)
_DSN_CREDS_RE = re.compile(r"(postgresql(?:\+psycopg)?://)[^@\s'\"]+@")
_STORAGE_BLOB_RE = re.compile(
    r"""(["']?\bpubrush_(?:guest_[A-Za-z0-9_-]+|token)\b["']?\s*[:=]\s*)(?:\{[^{}]*\}|"[^"]*"|'[^']*'|[^\s,;\]]+)""",
    re.IGNORECASE,
)


def register_secret(secret: str | None) -> None:
    """Register a runtime secret (and its URL-encoded form) for error redaction."""
    if not secret or not isinstance(secret, str):
        return
    cleaned = secret.strip()
    if len(cleaned) < 4:
        return
    candidates = {cleaned}
    quoted = urllib.parse.quote(cleaned, safe="")
    if len(quoted) >= 4:
        candidates.add(quoted)
    unquoted = urllib.parse.unquote(cleaned)
    if len(unquoted) >= 4:
        candidates.add(unquoted)
    with _SECRET_LOCK:
        _TRACKED_SECRETS.update(candidates)


def clear_tracked_secrets() -> None:
    """Clear the runtime secret registry (intended for isolated unit tests)."""
    with _SECRET_LOCK:
        _TRACKED_SECRETS.clear()


def _register_query_secrets(path_or_url: str) -> None:
    """Register any token/access_token query parameter values found in a path or URL."""
    try:
        parsed = urllib.parse.urlsplit(path_or_url)
    except ValueError:
        return
    params = urllib.parse.parse_qs(parsed.query, keep_blank_values=False)
    for key in ("token", "access_token"):
        for val in params.get(key, ()):
            register_secret(val)


def redact_sensitive(text: object, extra_secrets: Iterable[str] = ()) -> str:
    """Redact JWTs, Bearer headers, query tokens, credentials, DSNs, and localStorage blobs."""
    if text is None:
        return ""
    if isinstance(text, bytes):
        out = text.decode("utf-8", errors="replace")
    else:
        out = str(text)

    out = _DSN_CREDS_RE.sub(r"\1[REDACTED]@", out)
    out = _STORAGE_BLOB_RE.sub(r"\1[REDACTED]", out)
    out = _BEARER_RE.sub(r"\1[REDACTED]", out)
    out = _QUERY_TOKEN_RE.sub(r"\1[REDACTED]", out)
    out = _JSON_SECRET_RE.sub(r'\1"[REDACTED]"', out)
    out = _JWT_RE.sub("[REDACTED]", out)

    with _SECRET_LOCK:
        secrets_snapshot = set(_TRACKED_SECRETS)
    for item in extra_secrets:
        if item and isinstance(item, str) and len(item) >= 4:
            secrets_snapshot.add(item)
            quoted = urllib.parse.quote(item, safe="")
            if len(quoted) >= 4:
                secrets_snapshot.add(quoted)

    for secret in sorted(secrets_snapshot, key=len, reverse=True):
        if secret in out:
            out = out.replace(secret, "[REDACTED]")
    return out


def _is_forbidden_pubrush_host(host: str) -> bool:
    return host == "pubrush.com" or host.endswith(".pubrush.com") or "pubrush.com" in host


def _validate_web_url(raw_url: str, label: str = "BASE_WEB") -> tuple[urllib.parse.ParseResult, str, int]:
    candidate = (raw_url or "").strip()
    if not candidate:
        raise ValueError(f"{label} must be set to a local loopback URL")
    try:
        parsed = urllib.parse.urlparse(candidate)
        port = parsed.port
        hostname = parsed.hostname
    except ValueError:
        raise ValueError(redact_sensitive(f"Malformed {label} URL")) from None

    scheme = (parsed.scheme or "").lower()
    if scheme not in {"http", "https"}:
        raise ValueError(redact_sensitive(f"Refusing {label} scheme '{scheme}': require http or https"))
    if parsed.username or parsed.password:
        register_secret(parsed.password)
        raise ValueError(redact_sensitive(f"Refusing embedded credentials in {label}"))
    host = (hostname or "").lower()
    if not host or _is_forbidden_pubrush_host(host):
        raise ValueError(redact_sensitive(f"Refusing production {label} target: {host or '<empty>'}"))
    if host not in LOOPBACK_HOSTS:
        raise ValueError(
            redact_sensitive(
                f"Refusing non-loopback {label} target '{host}'; allowed hosts: {sorted(LOOPBACK_HOSTS)}"
            )
        )
    resolved_port = port or (443 if scheme == "https" else 80)
    return parsed, host, resolved_port


def _normalize_and_validate_db_dsn(raw_dsn: str) -> tuple[str, str]:
    candidate = (raw_dsn or "").strip()
    if not candidate:
        raise RuntimeError("PUBRUSH_E2E_DB_DSN must be set to an isolated staging PostgreSQL DSN")
    register_secret(candidate)

    try:
        parsed = urllib.parse.urlparse(candidate)
        port = parsed.port
        hostname = parsed.hostname
        if parsed.password:
            register_secret(parsed.password)
    except ValueError:
        raise ValueError("Malformed PUBRUSH_E2E_DB_DSN") from None

    scheme = (parsed.scheme or "").lower()
    if scheme not in {"postgresql", "postgresql+psycopg"}:
        raise ValueError(
            redact_sensitive(
                f"Refusing PUBRUSH_E2E_DB_DSN scheme '{scheme}'; require postgresql or postgresql+psycopg"
            )
        )
    host = (hostname or "").lower()
    if not host or _is_forbidden_pubrush_host(host):
        raise ValueError(
            redact_sensitive(f"Refusing production PostgreSQL host in PUBRUSH_E2E_DB_DSN: {host or '<empty>'}")
        )
    if host not in LOOPBACK_HOSTS:
        raise ValueError(
            redact_sensitive(
                f"Refusing non-loopback PostgreSQL host '{host}' in PUBRUSH_E2E_DB_DSN; allowed: {sorted(LOOPBACK_HOSTS)}"
            )
        )
    _ = port

    qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=False)
    for param_name in ("host", "hostaddr"):
        for val in qs.get(param_name, ()):
            norm_val = val.strip().strip("[]").lower()
            if _is_forbidden_pubrush_host(norm_val) or norm_val not in LOOPBACK_HOSTS:
                raise ValueError(
                    redact_sensitive(
                        f"Refusing non-loopback PostgreSQL {param_name}='{norm_val}' in PUBRUSH_E2E_DB_DSN"
                    )
                )

    raw_path = parsed.path or ""
    db_name = raw_path.lstrip("/")
    if not db_name or "/" in db_name:
        raise ValueError("PUBRUSH_E2E_DB_DSN must specify a valid single disposable database name")
    db_lower = db_name.lower()
    if db_lower in FORBIDDEN_DB_NAMES:
        raise ValueError(f"Refusing non-disposable database name '{db_name}' in PUBRUSH_E2E_DB_DSN")
    if not any(tok in db_lower for tok in DISPOSABLE_DB_TOKENS):
        raise ValueError(
            f"Refusing database name '{db_name}': must contain one of {DISPOSABLE_DB_TOKENS}"
        )

    if scheme == "postgresql+psycopg":
        normalized_dsn = urllib.parse.urlunparse(parsed._replace(scheme="postgresql"))
    else:
        normalized_dsn = candidate
    register_secret(normalized_dsn)
    return normalized_dsn, db_name


def validate_targets(base_web: str | None = None, db_dsn: str | None = None) -> dict[str, object]:
    """Validate that web and DB targets are strictly local loopback and disposable."""
    global WEB_SCHEME, WEB_HOST, WEB_PORT

    effective_web = (base_web if base_web is not None else BASE_WEB).rstrip("/")
    effective_dsn = db_dsn if db_dsn is not None else DB_DSN

    parsed_web, web_host, web_port = _validate_web_url(effective_web, label="BASE_WEB")
    web_scheme = (parsed_web.scheme or "http").lower()

    if base_web is None and BASE_API:
        _validate_web_url(BASE_API, label="BASE_API")

    normalized_dsn, db_name = _normalize_and_validate_db_dsn(effective_dsn)

    if base_web is None:
        WEB_SCHEME = web_scheme
        WEB_HOST = web_host
        WEB_PORT = web_port

    return {
        "base_web": effective_web,
        "web_scheme": web_scheme,
        "web_host": web_host,
        "web_port": web_port,
        "db_dsn": normalized_dsn,
        "db_name": db_name,
    }


def _resolve_effective_base_api(effective_web: str, api_path: str | None = None) -> str:
    effective_prefix = (api_path if api_path is not None else API_PATH).rstrip("/")
    if api_path is None and BASE_API and BASE_API.rstrip("/").startswith(effective_web.rstrip("/")):
        candidate = BASE_API.rstrip("/")
    else:
        candidate = f"{effective_web.rstrip('/')}{effective_prefix}"
    _validate_web_url(candidate, label="BASE_API")
    return candidate


def verify_disposable_stack_preflight(
    base_web: str | None = None,
    api_path: str | None = None,
    db_dsn: str | None = None,
    expected_alembic_revision: str | None = None,
) -> dict[str, object]:
    """Run read-only HTTP and PostgreSQL preflight checks before any write."""
    global _ACTIVE_DB_DSN

    targets = validate_targets(base_web=base_web, db_dsn=db_dsn)
    effective_web = str(targets["base_web"])
    effective_api = _resolve_effective_base_api(effective_web, api_path=api_path)
    expected_rev = expected_alembic_revision or EXPECTED_ALEMBIC_REVISION

    health_code, health_body = http_json("GET", f"{effective_api}/health")
    if health_code != 200 or not isinstance(health_body, dict) or health_body.get("status") != "ok":
        raise RuntimeError(
            redact_sensitive(
                f"Preflight failed: GET {effective_api}/health returned status={health_code} body={health_body}"
            )
        )

    del_code = http_get_status(f"{effective_web}/delete-account")
    if del_code != 200:
        raise RuntimeError(
            redact_sensitive(
                f"Preflight failed: GET {effective_web}/delete-account returned status={del_code}"
            )
        )

    prev_active_dsn = _ACTIVE_DB_DSN
    if db_dsn is not None:
        _ACTIVE_DB_DSN = str(targets["db_dsn"])
    try:
        current_db = psql("SELECT current_database();").strip()
        if current_db != targets["db_name"]:
            raise RuntimeError(
                f"Preflight failed: current_database()='{current_db}' != expected '{targets['db_name']}'"
            )

        alembic_rev = psql("SELECT version_num FROM alembic_version;").strip()
        if alembic_rev != expected_rev:
            raise RuntimeError(
                f"Preflight failed: alembic_version='{alembic_rev}' != expected '{expected_rev}'"
            )

        cols_out = psql(
            "SELECT column_name "
            "FROM information_schema.columns "
            "WHERE table_schema = current_schema() "
            "AND table_name = 'barathon_stops' "
            "AND column_name IN ('timer_deadline_at', 'timer_version');"
        )
        found_cols = {line.strip() for line in cols_out.splitlines() if line.strip()}
        required_cols = {"timer_deadline_at", "timer_version"}
        missing_cols = sorted(required_cols - found_cols)
        if missing_cols:
            raise RuntimeError(
                f"Preflight failed: barathon_stops missing required columns {missing_cols}"
            )
    finally:
        _ACTIVE_DB_DSN = prev_active_dsn

    return {
        "base_web": effective_web,
        "base_api": effective_api,
        "db_name": current_db,
        "alembic_revision": alembic_rev,
        "columns": sorted(found_cols),
    }


def ephemeral_password() -> str:
    pw = f"Qualif!{secrets.token_urlsafe(12)}9aA"
    register_secret(pw)
    return pw


def http_json(method: str, url: str, body=None, token: str | None = None):
    _validate_web_url(url, label="HTTP target")
    if token:
        register_secret(token)
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8")
            parsed = json.loads(raw) if raw else None
            if isinstance(parsed, dict):
                for key in ("access_token", "token"):
                    val = parsed.get(key)
                    if isinstance(val, str):
                        register_secret(val)
            return resp.status, parsed
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return exc.code, parsed
    except urllib.error.URLError as exc:
        raise RuntimeError(
            redact_sensitive(f"HTTP {method} {url} failed: {exc.reason}")
        ) from None


def http_get_status(url: str) -> int:
    _validate_web_url(url, label="HTTP target")
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return int(resp.status)
    except urllib.error.HTTPError as exc:
        return int(exc.code)
    except urllib.error.URLError as exc:
        raise RuntimeError(redact_sensitive(f"HTTP GET {url} failed: {exc.reason}")) from None


def psql(sql: str) -> str:
    raw_dsn = _ACTIVE_DB_DSN if _ACTIVE_DB_DSN is not None else DB_DSN
    normalized_dsn, _ = _normalize_and_validate_db_dsn(raw_dsn)
    try:
        out = subprocess.check_output(
            ["psql", normalized_dsn, "-tAc", sql],
            text=True,
            stderr=subprocess.PIPE,
            timeout=10,
        )
        return out.strip()
    except subprocess.CalledProcessError as exc:
        parts = [p for p in (getattr(exc, "stderr", None), getattr(exc, "output", None)) if p]
        detail = "\n".join(parts) if parts else f"exit status {exc.returncode}"
        raise RuntimeError(
            redact_sensitive(
                f"psql query failed (returncode={exc.returncode}): {detail}",
                extra_secrets=(raw_dsn, normalized_dsn),
            )
        ) from None
    except subprocess.TimeoutExpired:
        raise RuntimeError("psql query timed out after 10s (DSN redacted)") from None
    except OSError as exc:
        raise RuntimeError(
            redact_sensitive(
                f"psql execution error: {exc}",
                extra_secrets=(raw_dsn, normalized_dsn),
            )
        ) from None


class WsHandshakeError(RuntimeError):
    """Raised when a WebSocket HTTP upgrade does not return 101 Switching Protocols."""

    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


class MinimalWsClient:
    """Minimal RFC 6455 WebSocket client over loopback TCP for organizer/peer checks."""

    def __init__(
        self,
        path_and_query: str,
        host: str | None = None,
        port: int | None = None,
        use_tls: bool | None = None,
    ):
        _register_query_secrets(path_and_query)
        self.safe_path = redact_sensitive(path_and_query)

        target_host = host if host is not None else WEB_HOST
        target_port = port if port is not None else WEB_PORT
        target_tls = use_tls if use_tls is not None else (WEB_SCHEME == "https")

        norm_host = (target_host or "").lower()
        if not norm_host or _is_forbidden_pubrush_host(norm_host) or norm_host not in LOOPBACK_HOSTS:
            raise RuntimeError(redact_sensitive(f"Refusing non-loopback WS host: {norm_host or '<empty>'}"))

        key = base64.b64encode(os.urandom(16)).decode("ascii")
        sock = None
        try:
            sock = socket.create_connection((target_host, target_port), timeout=5)
            if target_tls:
                ctx = ssl.create_default_context()
                sock = ctx.wrap_socket(sock, server_hostname=target_host)

            req = (
                f"GET {path_and_query} HTTP/1.1\r\n"
                f"Host: {target_host}:{target_port}\r\n"
                f"Upgrade: websocket\r\n"
                f"Connection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\n"
                f"Sec-WebSocket-Version: 13\r\n\r\n"
            )
            sock.sendall(req.encode("ascii"))
            buf = b""
            while b"\r\n\r\n" not in buf:
                chunk = sock.recv(4096)
                if not chunk:
                    sock.close()
                    raise WsHandshakeError(
                        redact_sensitive(f"WS handshake closed early on {self.safe_path}")
                    )
                buf += chunk
            header_bytes, rest = buf.split(b"\r\n\r\n", 1)
            status_line = header_bytes.split(b"\r\n", 1)[0].decode("ascii", errors="replace")
            m = re.match(r"^HTTP/\d+(?:\.\d+)?\s+(\d{3})\b", status_line)
            status_code = int(m.group(1)) if m else None
            if status_code != 101:
                sock.close()
                raise WsHandshakeError(
                    redact_sensitive(f"WS handshake rejected on {self.safe_path}: {status_line}"),
                    status_code=status_code,
                )
        except WsHandshakeError:
            raise
        except Exception as exc:
            try:
                sock.close()
            except Exception:
                pass
            raise RuntimeError(
                redact_sensitive(f"WS handshake failed on {self.safe_path}: {exc}")
            ) from None
        self.sock = sock
        self.sock.settimeout(0.2)
        self.rx_buf = bytearray(rest)
        self.messages = []
        self.close_code: int | None = None
        self.closed = False
        self._stop = False
        self._lock = threading.Lock()
        self._send_lock = threading.Lock()
        self._thread = threading.Thread(target=self._reader, daemon=True)
        self._thread.start()

    def _read_exact(self, n: int) -> bytes:
        while len(self.rx_buf) < n:
            if self._stop:
                raise EOFError("stopped")
            try:
                chunk = self.sock.recv(4096)
                if not chunk:
                    raise EOFError("EOF")
                self.rx_buf.extend(chunk)
            except socket.timeout:
                continue
        out = bytes(self.rx_buf[:n])
        del self.rx_buf[:n]
        return out

    def _reader(self):
        try:
            while not self._stop:
                try:
                    b1, b2 = self._read_exact(2)
                except EOFError:
                    break
                opcode = b1 & 0x0F
                masked = (b2 & 0x80) != 0
                length = b2 & 0x7F
                if length == 126:
                    length = struct.unpack("!H", self._read_exact(2))[0]
                elif length == 127:
                    length = struct.unpack("!Q", self._read_exact(8))[0]
                mask_key = self._read_exact(4) if masked else b""
                payload = bytearray(self._read_exact(length))
                if masked:
                    for i in range(length):
                        payload[i] ^= mask_key[i % 4]
                if opcode == 0x8:
                    parsed_code = (
                        struct.unpack("!H", bytes(payload[:2]))[0]
                        if len(payload) >= 2
                        else None
                    )
                    with self._lock:
                        self.close_code = parsed_code
                        self.closed = True
                    break
                elif opcode == 0x9:
                    self._send_frame(0xA, bytes(payload))
                elif opcode == 0x1:
                    text = payload.decode("utf-8", errors="replace")
                    with self._lock:
                        try:
                            self.messages.append(json.loads(text))
                        except Exception:
                            self.messages.append({"raw": text})
        except Exception:
            with self._lock:
                self.closed = True
        finally:
            with self._lock:
                self.closed = True

    def _send_frame(self, opcode: int, data: bytes):
        mask = os.urandom(4)
        length = len(data)
        header = bytearray([0x80 | opcode])
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked_data = bytearray(length)
        for i, b in enumerate(data):
            masked_data[i] = b ^ mask[i % 4]
        with self._send_lock:
            self.sock.sendall(bytes(header) + bytes(masked_data))

    def send_json(self, obj: dict):
        self._send_frame(0x1, json.dumps(obj).encode("utf-8"))

    def wait_for_message(self, predicate, timeout_s: float = 8.0):
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            with self._lock:
                for msg in self.messages:
                    if predicate(msg):
                        return msg
            time.sleep(0.05)
        with self._lock:
            snapshot = list(self.messages)
        raise AssertionError(
            redact_sensitive(f"Timeout waiting for WS message on {self.safe_path}; received={snapshot}")
        )

    def wait_for_close(self, timeout_s: float = 6.0):
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            with self._lock:
                if self.closed:
                    return self.close_code
            time.sleep(0.05)
        raise AssertionError(f"Timeout waiting for WS close on {self.safe_path}")

    def close(self):
        self._stop = True
        try:
            self.sock.close()
        except Exception:
            pass
        if getattr(self, "_thread", None) and self._thread.is_alive():
            self._thread.join(timeout=0.5)


def expect_ws_rejected(path_and_query: str, timeout_s: float = 6.0) -> str:
    _register_query_secrets(path_and_query)
    safe_path = redact_sensitive(path_and_query)
    try:
        ws = MinimalWsClient(path_and_query)
    except WsHandshakeError as exc:
        assert exc.status_code in (401, 403), redact_sensitive(
            f"Expected 403/401 WS handshake rejection on {safe_path}, got status={exc.status_code}: {exc}"
        )
        return f"handshake_rejected:{exc.status_code}"
    except RuntimeError as exc:
        msg = redact_sensitive(str(exc))
        m = re.search(r"\bHTTP/\d+(?:\.\d+)?\s+(401|403)\b", msg)
        assert m is not None, f"Expected 403/401 WS handshake rejection on {safe_path}, got: {msg}"
        return f"handshake_rejected:{m.group(1)}"
    try:
        code = ws.wait_for_close(timeout_s=timeout_s)
        assert code == 1008, f"Expected WS close code 1008 on {safe_path}, got {code}"
        return f"closed:{code}"
    finally:
        ws.close()


def register_and_login(email: str, username: str, password: str, base_api: str | None = None):
    register_secret(password)
    api_base = (base_api or BASE_API).rstrip("/")
    code, reg = http_json(
        "POST",
        f"{api_base}/register",
        {"email": email, "username": username, "password": password},
    )
    assert code in (200, 201), redact_sensitive(f"Register failed ({code}): {reg}")
    code, login = http_json(
        "POST",
        f"{api_base}/login",
        {"email": email, "password": password},
    )
    assert code == 200, redact_sensitive(f"Login failed ({code}): {login}")
    if not isinstance(login, dict) or not isinstance(login.get("access_token"), str):
        raise AssertionError("Login response missing access_token (redacted)")
    token = login["access_token"]
    register_secret(token)
    code, me = http_json("GET", f"{api_base}/me", token=token)
    assert code == 200, redact_sensitive(f"/me failed ({code}): {me}")
    return me["id"], token


def run_e2e() -> int:
    preflight = verify_disposable_stack_preflight()
    effective_web = str(preflight["base_web"])
    effective_api = str(preflight["base_api"])
    if sync_playwright is None:
        raise RuntimeError("playwright is required to run Chrome E2E scenarios")

    ts = int(time.time())
    orga_id, orga_token = register_and_login(
        f"orga_{ts}@example.com", f"Orga_{ts}", ephemeral_password(), base_api=effective_api
    )
    print(f"[1/4] Registered Organizer id={orga_id}")

    status, barathon = http_json(
        "POST",
        f"{effective_api}/barathons",
        {
            "name": f"Barathon Qualif {ts}",
            "start_datetime": "2026-12-13T20:00:00Z",
            "end_datetime": "2026-12-14T02:00:00Z",
            "travel_time_between_bars_minutes": 10,
            "max_time_in_bar_minutes": 1,
            "participant_user_ids": [],
            "stops": [
                {"name": "Le Petit Bar", "stop_type": "bar", "latitude": 48.8566, "longitude": 2.3522, "stop_order": 1},
                {"name": "Le Grand Bar", "stop_type": "bar", "latitude": 48.8606, "longitude": 2.3376, "stop_order": 2},
            ],
        },
        token=orga_token,
    )
    assert status == 201, redact_sensitive(f"Create barathon failed ({status}): {barathon}")
    barathon_id = barathon["id"]
    join_code = barathon["join_code"]
    stop1_id = barathon["stops"][0]["id"]
    stop2_id = barathon["stops"][1]["id"]

    status, started = http_json("POST", f"{effective_api}/barathons/{barathon_id}/start", token=orga_token)
    assert status == 200 and started["status"] == "started", redact_sensitive(f"Start failed: {started}")

    orga_ws = MinimalWsClient(f"{API_PATH}/ws/barathons/{barathon_id}?token={urllib.parse.quote(orga_token)}")
    orga_ws.send_json({"type": "PING"})
    orga_ws.wait_for_message(lambda m: m.get("type") == "PONG", timeout_s=4.0)

    launch_kwargs = {"headless": True, "args": ["--no-sandbox"]}
    if CHROME_PATH:
        launch_kwargs["executable_path"] = CHROME_PATH

    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_kwargs)

        # ------------------------------------------------------------------
        # SCENARIO 1: Chrome Guest Join -> GPS -> Revocation -> Effective check
        # ------------------------------------------------------------------
        guest_ctx = browser.new_context(
            permissions=["geolocation"],
            geolocation={"latitude": 48.8570, "longitude": 2.3530, "accuracy": 8},
        )
        guest_ctx.add_init_script("""
            (() => {
              window.__qualifGeo = { watches: [], cleared: [] };
              window.__qualifWsCloses = [];
              const origWatch = navigator.geolocation.watchPosition.bind(navigator.geolocation);
              const origClear = navigator.geolocation.clearWatch.bind(navigator.geolocation);
              navigator.geolocation.watchPosition = (success, error, opts) => {
                const id = origWatch(success, error, opts);
                window.__qualifGeo.watches.push(id);
                return id;
              };
              navigator.geolocation.clearWatch = (id) => {
                window.__qualifGeo.cleared.push(id);
                return origClear(id);
              };
              const OrigWebSocket = window.WebSocket;
              window.WebSocket = new Proxy(OrigWebSocket, {
                construct(target, args) {
                  const ws = new target(...args);
                  ws.addEventListener("close", (ev) => {
                    window.__qualifWsCloses.push({ code: ev.code, wasClean: ev.wasClean });
                  });
                  return ws;
                },
              });
            })();
        """)
        guest_page = guest_ctx.new_page()

        ws_events = []

        def on_ws(ws):
            record = {"url": redact_sensitive(ws.url), "sent": [], "received": [], "closed": False}
            ws_events.append(record)
            ws.on("framesent", lambda payload: record["sent"].append(redact_sensitive(payload)))
            ws.on("framereceived", lambda payload: record["received"].append(redact_sensitive(payload)))
            ws.on("close", lambda: record.__setitem__("closed", True))

        guest_page.on("websocket", on_ws)
        guest_page.goto(f"{effective_web}/join/{join_code}", wait_until="domcontentloaded")
        guest_page.get_by_placeholder("Ex : Sophie, Thomas, Alex…").fill("SophieChrome")
        guest_page.locator("button[type='submit']").click()
        guest_page.get_by_text("En direct").first.wait_for(timeout=15000)

        storage_raw = guest_page.evaluate(
            "(code) => window.localStorage.getItem('pubrush_guest_' + code)", join_code
        )
        assert storage_raw, "Expected guest session in localStorage"
        register_secret(storage_raw)
        guest_session = json.loads(storage_raw)
        guest_user_id = guest_session["user_id"]
        guest_token = guest_session["token"]
        register_secret(guest_token)
        assert "latitude" not in storage_raw and "longitude" not in storage_raw, (
            "Unexpected GPS coordinates found in guest localStorage"
        )

        code, orga_view = http_json("GET", f"{effective_api}/barathons/{barathon_id}", token=orga_token)
        assert code == 200, redact_sensitive(f"GET barathon failed ({code}): {orga_view}")
        participant_ids = [pt["user"]["id"] for pt in orga_view["participants"]]
        assert guest_user_id in participant_ids, f"Guest missing from participants: ids={participant_ids}"

        guest_page.get_by_role("button", name="Activer GPS").click()
        guest_page.get_by_role("button", name="Désactiver").wait_for(timeout=8000)

        loc_msg = orga_ws.wait_for_message(
            lambda m: m.get("type") == "FRIEND_LOCATION_UPDATE" and m.get("payload", {}).get("user_id") == guest_user_id,
            timeout_s=10.0,
        )
        assert abs(loc_msg["payload"]["latitude"] - 48.8570) < 0.01

        assert psql(
            "SELECT count(*) FROM information_schema.columns "
            "WHERE column_name IN ('user_latitude', 'user_longitude', 'last_latitude', 'last_longitude');"
        ) == "0"

        geo_before = guest_page.evaluate("() => window.__qualifGeo")
        assert len(geo_before["watches"]) >= 1, f"Expected active geolocation watch: {geo_before}"
        sent_before_revoke = len(ws_events[0]["sent"])

        code, del_res = http_json(
            "DELETE",
            f"{effective_api}/barathons/{barathon_id}/participants/{guest_user_id}",
            token=orga_token,
        )
        assert code == 200, redact_sensitive(f"DELETE participant failed ({code}): {del_res}")
        assert guest_user_id not in [pt["user"]["id"] for pt in del_res["participants"]]

        orga_ws.wait_for_message(
            lambda m: m.get("type") == "FRIEND_LOCATION_EXPIRED" and m.get("payload", {}).get("user_id") == guest_user_id,
            timeout_s=6.0,
        )

        guest_page.get_by_text("Accès interrompu").first.wait_for(timeout=10000)
        time.sleep(1.5)
        geo_after = guest_page.evaluate("() => window.__qualifGeo")
        assert set(geo_before["watches"]).issubset(set(geo_after["cleared"])), (
            f"GPS watch not cleared! before={geo_before} after={geo_after}"
        )

        storage_after = guest_page.evaluate(
            "(code) => window.localStorage.getItem('pubrush_guest_' + code)", join_code
        )
        assert storage_after is None, "Guest session should be removed after revocation (value redacted)"
        assert len(ws_events) == 1 and ws_events[0]["closed"], redact_sensitive(
            f"Expected single WS closed without reconnect: count={len(ws_events)} events={ws_events}"
        )
        ws_closes = guest_page.evaluate("() => window.__qualifWsCloses || []")
        assert [c["code"] for c in ws_closes] == [1008], (
            f"Expected guest browser WS close code [1008], got: {ws_closes}"
        )

        guest_ctx.set_geolocation({"latitude": 48.8620, "longitude": 2.3400, "accuracy": 5})
        time.sleep(1.2)
        loc_frames_after = [f for f in ws_events[0]["sent"][sent_before_revoke:] if "UPDATE_LOCATION" in str(f)]
        assert not loc_frames_after, redact_sensitive(
            f"Unexpected UPDATE_LOCATION after revocation: count={len(loc_frames_after)}"
        )

        for path in [
            f"/barathons/{barathon_id}",
            f"/barathons/{barathon_id}/active-view",
            f"/barathons/{barathon_id}/my-role",
            f"/barathons/{barathon_id}/roles",
            f"/barathons/{barathon_id}/expenses",
            f"/barathons/{barathon_id}/photo-mystery",
        ]:
            c, body = http_json("GET", f"{effective_api}{path}", token=guest_token)
            assert c == 403, redact_sensitive(f"Expected 403 on GET {path}, got {c}: {body}")

        c, _ = http_json(
            "POST",
            f"{effective_api}/barathons/{barathon_id}/stops/{stop1_id}/timer",
            {"action": "start", "version": 0},
            token=guest_token,
        )
        assert c == 403, f"Expected 403 on POST timer, got {c}"

        assert psql(f"SELECT count(*) FROM barathon_participants WHERE barathon_id={barathon_id} AND user_id={guest_user_id};") == "0"
        assert psql(f"SELECT count(*) FROM photo_secure_guests WHERE barathon_id={barathon_id} AND user_id={guest_user_id};") == "0"
        expect_ws_rejected(f"{API_PATH}/ws/barathons/{barathon_id}?token={urllib.parse.quote(guest_token)}")

        guest_ctx.close()
        print("[2/4] PASS Scenario 1: Guest revocation effective (Chrome UI + GPS stopped + REST 403 + WS 1008 + marker expired + DB cleaned)")

        # ------------------------------------------------------------------
        # SCENARIO 2: Disposable account deletion (/delete-account -> DELETE /me)
        # ------------------------------------------------------------------
        jetable_email = f"jetable_{ts}@example.com"
        jetable_pass = ephemeral_password()
        jetable_id, jetable_token = register_and_login(
            jetable_email, f"Jetable_{ts}", jetable_pass, base_api=effective_api
        )

        c, solo_b = http_json(
            "POST",
            f"{effective_api}/barathons",
            {
                "name": f"Solo Jetable {ts}",
                "start_datetime": "2026-12-13T21:00:00Z",
                "end_datetime": "2026-12-14T01:00:00Z",
                "travel_time_between_bars_minutes": 5,
                "max_time_in_bar_minutes": 1,
                "participant_user_ids": [],
                "stops": [{"name": "Bar Solo", "stop_type": "bar", "latitude": 48.85, "longitude": 2.35, "stop_order": 1}],
            },
            token=jetable_token,
        )
        assert c == 201, redact_sensitive(f"Create solo barathon failed ({c}): {solo_b}")
        solo_id = solo_b["id"]

        c, _ = http_json("POST", f"{effective_api}/forgot-password/request", {"email": jetable_email})
        assert c == 200
        assert psql(f"SELECT count(*) FROM password_reset_tokens WHERE lower(email)=lower('{jetable_email}');") == "1"
        assert int(psql(f"SELECT count(*) FROM app_usage_logs WHERE user_id={jetable_id};")) >= 1
        c, _ = http_json(
            "POST",
            f"{effective_api}/barathons/{barathon_id}/participants",
            {"participant_user_ids": [jetable_id]},
            token=orga_token,
        )
        assert c == 200

        jet_me_ws = MinimalWsClient(f"{API_PATH}/ws/me?token={urllib.parse.quote(jetable_token)}")
        jet_bar_ws = MinimalWsClient(f"{API_PATH}/ws/barathons/{barathon_id}?token={urllib.parse.quote(jetable_token)}")
        jet_bar_ws.send_json({"type": "UPDATE_LOCATION", "latitude": 48.858, "longitude": 2.354})
        orga_ws.wait_for_message(
            lambda m: m.get("type") == "FRIEND_LOCATION_UPDATE" and m.get("payload", {}).get("user_id") == jetable_id,
            timeout_s=6.0,
        )

        del_ctx = browser.new_context()
        del_page = del_ctx.new_page()
        del_page.goto(f"{effective_web}/delete-account", wait_until="networkidle")
        stale_tok = "stale-token-to-clear"
        register_secret(stale_tok)
        del_page.evaluate(
            "(tok) => window.localStorage.setItem('pubrush_token', tok)",
            stale_tok,
        )
        del_page.get_by_placeholder("votre-email@exemple.com").fill(jetable_email)
        del_page.get_by_placeholder("••••••••••••").fill(jetable_pass)
        del_page.locator("input[type='checkbox']").check()
        del_page.get_by_role("button", name="Supprimer définitivement mon compte maintenant").click()
        del_page.get_by_text("Votre compte a été supprimé avec succès").wait_for(timeout=15000)

        tok_after = del_page.evaluate("() => window.localStorage.getItem('pubrush_token')")
        assert tok_after is None, "pubrush_token should be deleted on /delete-account (value redacted)"

        orga_ws.wait_for_message(
            lambda m: m.get("type") == "FRIEND_LOCATION_EXPIRED" and m.get("payload", {}).get("user_id") == jetable_id,
            timeout_s=6.0,
        )
        me_close_code = jet_me_ws.wait_for_close(timeout_s=6.0)
        assert me_close_code == 1008, f"Expected /ws/me close code 1008, got {me_close_code}"
        bar_close_code = jet_bar_ws.wait_for_close(timeout_s=6.0)
        assert bar_close_code == 1008, f"Expected /ws/barathons close code 1008, got {bar_close_code}"
        jet_me_ws.close()
        jet_bar_ws.close()

        assert psql(f"SELECT count(*) FROM users WHERE id={jetable_id};") == "0"
        assert psql(f"SELECT count(*) FROM barathons WHERE id={solo_id};") == "0"
        assert psql(f"SELECT count(*) FROM barathon_stops WHERE barathon_id={solo_id};") == "0"
        assert psql(f"SELECT count(*) FROM barathon_participants WHERE user_id={jetable_id};") == "0"
        assert psql(f"SELECT count(*) FROM app_usage_logs WHERE user_id={jetable_id};") == "0"
        assert psql(f"SELECT count(*) FROM password_reset_tokens WHERE lower(email)=lower('{jetable_email}');") == "0"

        c, _ = http_json("GET", f"{effective_api}/me", token=jetable_token)
        assert c == 401, f"Expected 401 on /me with deleted user JWT, got {c}"
        c, _ = http_json("POST", f"{effective_api}/login", {"email": jetable_email, "password": jetable_pass})
        assert c == 401, f"Expected 401 on login after deletion, got {c}"
        expect_ws_rejected(f"{API_PATH}/ws/me?token={urllib.parse.quote(jetable_token)}")
        expect_ws_rejected(f"{API_PATH}/ws/barathons/{barathon_id}?token={urllib.parse.quote(jetable_token)}")

        del_ctx.close()
        print("[3/4] PASS Scenario 2: Disposable account deleted via /delete-account (Chrome UI + peer marker expired + WS 1008 + DB purged + REST 401)")

        # ------------------------------------------------------------------
        # SCENARIO 3: Timer expiration (00:00 stays active & allows next-step)
        # ------------------------------------------------------------------
        timer_ctx = browser.new_context()
        timer_page = timer_ctx.new_page()
        timer_page.goto(f"{effective_web}/join/{join_code}", wait_until="domcontentloaded")
        timer_page.get_by_placeholder("Ex : Sophie, Thomas, Alex…").fill("ChronoChrome")
        timer_page.locator("button[type='submit']").click()
        timer_page.get_by_text("Chrono en attente").wait_for(timeout=15000)

        c, _ = http_json(
            "POST",
            f"{effective_api}/barathons/{barathon_id}/stops/{stop1_id}/timer",
            {"action": "start", "version": 0, "duration_seconds": 60},
            token=orga_token,
        )
        assert c == 204, f"Timer start failed ({c})"
        timer_page.get_by_text("Temps restant").wait_for(timeout=8000)

        psql(
            f"""
            UPDATE barathon_stops
            SET entered_at = (NOW() AT TIME ZONE 'UTC') - interval '56.5 seconds',
                timer_deadline_at = (NOW() AT TIME ZONE 'UTC') + interval '3.5 seconds',
                timer_version = timer_version + 1
            WHERE id = {stop1_id} AND barathon_id = {barathon_id};
            """
        )
        timer_page.reload(wait_until="domcontentloaded")
        timer_page.get_by_text("Temps restant").wait_for(timeout=10000)

        timer_page.get_by_text("00:00").first.wait_for(timeout=10000)
        time.sleep(1.5)
        timer_page.get_by_text("00:00").first.wait_for(timeout=2000)
        timer_page.get_by_text("En direct").first.wait_for(timeout=2000)

        c, active_state = http_json("GET", f"{effective_api}/barathons/{barathon_id}", token=orga_token)
        assert c == 200 and active_state["status"] == "started", redact_sensitive(
            f"Expected barathon still started at 00:00: {active_state.get('status')}"
        )

        c, next_res = http_json(
            "POST",
            f"{effective_api}/barathons/{barathon_id}/next-step?expected_stop_id={stop1_id}",
            token=orga_token,
        )
        assert c == 200, redact_sensitive(f"next-step after timer expiry failed ({c}): {next_res}")

        timer_page.get_by_text("Le Grand Bar").first.wait_for(timeout=10000)
        timer_page.get_by_text("Chrono en attente").first.wait_for(timeout=10000)
        c, after_state = http_json("GET", f"{effective_api}/barathons/{barathon_id}", token=orga_token)
        assert c == 200 and after_state["status"] == "started" and after_state["stop_timer"]["stop_id"] == stop2_id

        timer_ctx.close()
        browser.close()
        print("[4/4] PASS Scenario 3: Timer reached 00:00 while barathon stayed started and next-step advanced cleanly to Stop 2")

    orga_ws.close()

    if PROXY_LOG:
        with open(PROXY_LOG, "r", encoding="utf-8") as fh:
            log_text = fh.read()
        assert "token=[REDACTED]" in log_text, "Expected WS token redaction in proxy log"
        for raw_secret in (orga_token, guest_token, jetable_token):
            assert raw_secret not in log_text, "RAW JWT leaked in proxy log!"
        print("PASS Security: Proxy log redacted all tokens cleanly.")
    else:
        print("INFO Security: PUBRUSH_E2E_PROXY_LOG unset; skipped proxy log redaction check.")

    return 0


def main() -> int:
    try:
        return run_e2e()
    except Exception as exc:
        detail = redact_sensitive(str(exc) or repr(exc))
        print(f"ERROR ({type(exc).__name__}): {detail}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
