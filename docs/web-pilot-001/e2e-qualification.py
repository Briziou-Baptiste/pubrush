#!/usr/bin/env python3
"""
Reproducible End-to-End Chrome + PostgreSQL qualification suite for PubRush
(WEB-PILOT-001 / PR #6 + WEB-TIMER-SYNC-001 / PR #8).

Scenarios for a fresh, isolated stack:
1. Guest geolocation + live marker -> Organizer revocation -> REST 403, WS 1008,
   GPS watch cleared, peer marker expired, localStorage cleared, DB rows removed.
2. Disposable account deletion via /delete-account (Chrome UI) -> peer
   FRIEND_LOCATION_EXPIRED, open WS closed 1008, DB purge, JWT invalidation (401/1008).
3. Stop timer expiry reaching 00:00 on active barathon -> barathon stays started ->
   next-step advances cleanly to stop 2 in Chrome.
4. Proxy log redaction and PostgreSQL zero-GPS column verification.

Run via run-e2e.sh only. No target arguments or external DSNs.
"""

from __future__ import annotations

from contextlib import contextmanager, ExitStack
from pathlib import Path
import tempfile
import base64
import json
import os
import re
import secrets
import socket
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

WEB_HOST, WEB_PORT, WEB_SCHEME = "127.0.0.1", 18445, "http"
BASE_WEB = f"http://{WEB_HOST}:{WEB_PORT}"
API_PATH = "/api-proxy"
BASE_API = BASE_WEB + API_PATH
PROXY_LOG = "/tmp/e2e-proxy.log"
DB_NAME = "pubrush_qualif"
EXPECTED_ALEMBIC_REVISION = "d5a4a8f4e671"
_nonce = _db_socket = None
_verified = False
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
    r"""(["']?(?:access_token|refresh_token|token|password|secret|join_code|invitation_code|joinCode|nonce)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}\]]+)""",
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
    out = re.sub(r"(?i)(/join/|/by-code/|pubrush_guest_|\b(?:join_code|code|invitation_code)=)[\w%-]+",
                 r"\1[REDACTED]", out)
    out = re.sub(r"(?i)\bRUSH(?:-|%2D)[A-Z0-9]{4,}\b", "[REDACTED]", out)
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


def validate_targets():
    if any(key.startswith("PUBRUSH_E2E_") or key.startswith("PG") or key == "DATABASE_URL"
           for key in os.environ):
        raise RuntimeError("External E2E targets and PostgreSQL overrides are forbidden")
    if (BASE_WEB, BASE_API, API_PATH, WEB_HOST, WEB_PORT, WEB_SCHEME) != (
        "http://127.0.0.1:18445", "http://127.0.0.1:18445/api-proxy",
        "/api-proxy", "127.0.0.1", 18445, "http",
    ):
        raise RuntimeError("Unexpected qualification origin")


def _check_origin(url):
    parsed = urllib.parse.urlsplit(url)
    if (parsed.scheme != "http" or parsed.netloc != "127.0.0.1:18445"
            or "\\" in url or any(ord(c) < 32 for c in url)):
        raise ValueError("Outside qualification origin")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise RuntimeError("HTTP redirect refused")


_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def _guard_browser(route):
    # Playwright's continue_ may follow redirects without another interception.
    # Inspect the first response ourselves and never forward a Location.
    try:
        _check_origin(route.request.url)
    except ValueError:
        route.abort()
        return
    response = route.fetch(max_redirects=0)
    if 300 <= response.status < 400:
        route.abort()
        raise RuntimeError("Browser redirect refused")
    headers = dict(response.headers)
    headers["content-security-policy"] = "connect-src 'self' ws://127.0.0.1:18445"
    route.fulfill(response=response, headers=headers)


def _browser_context(browser, **kwargs):
    context = browser.new_context(service_workers="block", **kwargs)
    # Under --network none (loopback-only netns), Chromium reports navigator.onLine=false.
    context.add_init_script(
        "Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true });"
    )
    context.route("**/*", _guard_browser)
    return context


_SYS_NET_DIR = Path("/sys/class/net")
_INACTIVE_KERNEL_TUNNELS = frozenset({
    "tunl0", "gre0", "gretap0", "erspan0",
    "ip_vti0", "ip6_vti0", "sit0", "ip6tnl0", "ip6gre0",
})


def _network_isolated() -> bool:
    """Verify --network none: lo present, and any other interface is an inactive kernel tunnel."""
    names = {name for _, name in socket.if_nameindex()}
    if "lo" not in names:
        return False
    for name in names - {"lo"}:
        if name not in _INACTIVE_KERNEL_TUNNELS:
            return False
        iface = _SYS_NET_DIR / name
        try:
            flags = int((iface / "flags").read_text(encoding="ascii").strip(), 16)
            state = (iface / "operstate").read_text(encoding="ascii").strip().lower()
        except (OSError, ValueError):
            return False
        if (flags & 0x41) or state != "down":  # IFF_UP (0x1) | IFF_RUNNING (0x40)
            return False
    return True


def _stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


@contextmanager
def disposable_stack():
    global _nonce, _db_socket, _verified
    validate_targets()
    if (sys.argv[1:] or not __debug__ or os.getuid() != 10000
            or Path.cwd() != Path("/suite/backend")
            or not _network_isolated()):
        raise RuntimeError("Use run-e2e.sh in its isolated container")
    with tempfile.TemporaryDirectory(dir="/tmp") as work, ExitStack() as cleanup:
        data = Path(work) / "data"
        env = {"PATH": os.environ["PATH"], "HOME": work, "LANG": "C.UTF-8"}
        quiet = dict(stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def run(*cmd, extra=None):
            subprocess.run(cmd, check=True, timeout=60, env={**env, **(extra or {})}, **quiet)

        def start(*cmd, extra=None):
            proc = subprocess.Popen(cmd, env={**env, **(extra or {})}, **quiet)
            cleanup.callback(_stop, proc)
            return proc

        run("initdb", "-D", str(data), "-U", "pubrush", "--auth-local=trust",
            "--auth-host=reject", "--encoding=UTF8", "--no-locale")
        nonce = secrets.token_hex(32)
        register_secret(nonce)
        with (data / "postgresql.conf").open("a") as conf:
            conf.write(f"\nlisten_addresses = ''\nunix_socket_directories = '{work}'\n"
                       f"pubrush.qualification_nonce = '{nonce}'\n")
        run("pg_ctl", "-D", str(data), "-l", str(data / "server.log"), "-w", "start")
        cleanup.callback(run, "pg_ctl", "-D", str(data), "-m", "immediate", "-w", "stop")
        run("createdb", "-h", work, "-U", "pubrush", DB_NAME)
        db_env = {"DATABASE_URL": f"postgresql+psycopg://pubrush@/{DB_NAME}?host={work}",
                  "PYTHON_DOTENV_DISABLED": "1", "PYTHONPATH": "."}
        run("python", "-m", "alembic", "upgrade", "head", extra=db_env)
        services = [
            start("python", "-m", "uvicorn", "e2e_api:app", "--port", "18000",
                  "--lifespan", "off", "--no-access-log",
                  extra={**db_env, "JWT_SECRET_KEY": secrets.token_hex(32)}),
            start("node", "/suite/web/server.js",
                  extra={"HOSTNAME": WEB_HOST, "PORT": "3001", "NEXT_TELEMETRY_DISABLED": "1"}),
            start("node", "private-recette-proxy.mjs", "--port", str(WEB_PORT),
                  "--log-file", PROXY_LOG),
        ]
        for _ in range(150):
            if any(p.poll() is not None for p in services):
                raise RuntimeError("Disposable service exited before preflight")
            try:
                if http_get_status(BASE_API + "/health") == http_get_status(BASE_WEB + "/delete-account") == 200:
                    break
            except urllib.error.URLError:
                pass
            time.sleep(0.1)
        else:
            raise RuntimeError("Disposable services failed to start")
        _nonce, _db_socket = nonce, work
        try:
            yield
        finally:
            _nonce = _db_socket = None
            _verified = False


def verify_disposable_stack_preflight():
    global _verified
    _verified = False
    validate_targets()
    if not _nonce or not _db_socket:
        raise RuntimeError("No disposable stack owned by this run")
    status, health = http_json("GET", BASE_API + "/health")
    if status != 200 or not isinstance(health, dict) or health.get("status") != "ok":
        raise RuntimeError("Preflight failed on /health")
    if http_get_status(BASE_WEB + "/delete-account") != 200:
        raise RuntimeError("Preflight failed on /delete-account")
    if psql("SELECT current_database()") != DB_NAME:
        raise RuntimeError("Unexpected current_database")
    if psql("SELECT version_num FROM alembic_version") != EXPECTED_ALEMBIC_REVISION:
        raise RuntimeError("Unexpected alembic_version")
    columns = psql(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() "
        "AND table_name = 'barathon_stops' AND column_name IN ('timer_deadline_at', 'timer_version')"
    ).splitlines()
    if sorted(columns) != ["timer_deadline_at", "timer_version"]:
        raise RuntimeError("Expected timer_deadline_at and timer_version")
    cluster = psql("SELECT system_identifier::text FROM pg_control_system()")
    marker = psql("SELECT current_setting('pubrush.qualification_nonce')")
    status, proof = http_json("GET", BASE_API + "/_qualification/identity")
    if (not cluster.isdigit() or marker != _nonce or status != 200
            or proof != {"database": DB_NAME, "cluster": cluster, "nonce": _nonce}):
        raise RuntimeError("API and PostgreSQL identity mismatch")
    _verified = True
    return {"base_web": BASE_WEB, "base_api": BASE_API, "db_name": DB_NAME,
            "alembic_revision": EXPECTED_ALEMBIC_REVISION, "columns": sorted(columns)}


def ephemeral_password() -> str:
    pw = f"Qualif!{secrets.token_urlsafe(12)}9aA"
    register_secret(pw)
    return pw


def http_json(method: str, url: str, body=None, token: str | None = None):
    _check_origin(url)
    if method != "GET" and not _verified:
        raise RuntimeError("Write before identity verification")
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
        with _HTTP.open(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8")
            parsed = json.loads(raw) if raw else None
            if isinstance(parsed, dict):
                for key in ("access_token", "token", "join_code"):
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
    _check_origin(url)
    req = urllib.request.Request(url, method="GET")
    try:
        with _HTTP.open(req, timeout=10) as resp:
            return int(resp.status)
    except urllib.error.HTTPError as exc:
        return int(exc.code)


def psql(sql: str) -> str:
    if not _db_socket or not _nonce:
        raise RuntimeError("No disposable database") from None
    # No URI, password, SQL or host-supplied libpq options in argv. Only the
    # private Unix socket exists, and preflight sessions are read-only.
    env = {"PATH": os.environ["PATH"], "PGHOST": _db_socket, "PGUSER": "pubrush",
           "PGDATABASE": DB_NAME, "PGOPTIONS": "-c statement_timeout=8000"}
    if not _verified:
        if not sql.lstrip().upper().startswith("SELECT "):
            raise RuntimeError("SQL write before identity verification")
        env["PGOPTIONS"] += " -c default_transaction_read_only=on"
    try:
        return subprocess.check_output(
            ["psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1"],
            input=sql, text=True, env=env, stderr=subprocess.PIPE, timeout=10,
        ).strip()
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError("Qualification SQL failed (details redacted)") from None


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

        if ((target_host, target_port, target_tls) != ("127.0.0.1", WEB_PORT, False)
                or not path_and_query.startswith("/api-proxy/ws/")
                or any(ord(c) < 32 for c in path_and_query)):
            raise RuntimeError("Unexpected WebSocket origin or path")

        key = base64.b64encode(os.urandom(16)).decode("ascii")
        sock = None
        try:
            sock = socket.create_connection((target_host, target_port), timeout=5)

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
    register_secret(join_code)
    stop1_id = barathon["stops"][0]["id"]
    stop2_id = barathon["stops"][1]["id"]

    status, started = http_json("POST", f"{effective_api}/barathons/{barathon_id}/start", token=orga_token)
    assert status == 200 and started["status"] == "started", redact_sensitive(f"Start failed: {started}")

    orga_ws = MinimalWsClient(f"{API_PATH}/ws/barathons/{barathon_id}?token={urllib.parse.quote(orga_token)}")
    orga_ws.send_json({"type": "PING"})
    orga_ws.wait_for_message(lambda m: m.get("type") == "PONG", timeout_s=4.0)

    # Disable Chromium Local Network Access checks only for this disposable
    # --network none browser; external access stays blocked by netns + _guard_browser.
    launch_kwargs = {
        "headless": True,
        "args": ["--no-sandbox", "--disable-features=LocalNetworkAccessChecks"],
    }

    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_kwargs)

        # ------------------------------------------------------------------
        # SCENARIO 1: Chrome Guest Join -> GPS -> Revocation -> Effective check
        # ------------------------------------------------------------------
        guest_ctx = _browser_context(browser,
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
        guest_page.get_by_text("En direct", exact=True).first.wait_for(timeout=15000)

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

        del_ctx = _browser_context(browser)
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
        timer_ctx = _browser_context(browser)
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
        timer_page.get_by_text("En direct", exact=True).first.wait_for(timeout=2000)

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

    with open(PROXY_LOG, "r", encoding="utf-8") as fh:
        log_text = fh.read()
    assert "token=[REDACTED]" in log_text, "Expected WS token redaction in proxy log"
    for raw_secret in (orga_token, guest_token, jetable_token, join_code):
        assert raw_secret not in log_text, "Secret leaked in proxy log!"
    print("PASS Security: Proxy log redacted all tokens cleanly.")

    return 0


def main() -> int:
    try:
        with disposable_stack():
            return run_e2e()
    except Exception as exc:
        detail = redact_sensitive(str(exc) or repr(exc))
        print(f"ERROR ({type(exc).__name__}): {detail}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
