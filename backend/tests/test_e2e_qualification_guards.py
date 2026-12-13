from __future__ import annotations

import ast
import importlib.util
import os
import json
import py_compile
import socket
import struct
import subprocess
import sys
import threading
import traceback
import urllib.error
from pathlib import Path
from unittest.mock import Mock

import pytest


REPO_ROOT = Path(__file__).resolve().parents[2]
E2E_SCRIPT_PATH = REPO_ROOT / "docs" / "web-pilot-001" / "e2e-qualification.py"

SYNTHETIC_JWT = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJzdWIiOiI5OTkiLCJyb2xlIjoiZ3Vlc3QifQ."
    "SyntheticSig_Abc123_-Xyz"
)


def load_e2e_module():
    """Compile and import docs/web-pilot-001/e2e-qualification.py on Python 3.9+."""
    py_compile.compile(str(E2E_SCRIPT_PATH), doraise=True)
    spec = importlib.util.spec_from_file_location("e2e_qualification_under_test", E2E_SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def e2e_mod(monkeypatch):
    for key in list(os.environ):
        if key.startswith(("PG", "PUBRUSH_E2E_")) or key == "DATABASE_URL":
            monkeypatch.delenv(key)
    mod = load_e2e_module()
    mod.clear_tracked_secrets()
    yield mod
    mod.clear_tracked_secrets()


def _ws_frame(opcode: int, payload: bytes = b"") -> bytes:
    length = len(payload)
    header = bytearray([0x80 | opcode])
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", length))
    return bytes(header) + payload


class _LoopbackWsServer:
    """Minimal single-connection loopback TCP server for RFC 6455 guard tests."""

    def __init__(self, handler):
        self.handler = handler
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.patch = pytest.MonkeyPatch()
        self.pair = None
        try:
            self.sock.bind(("127.0.0.1", 0))
        except PermissionError:
            # Offline runners may prohibit listen(). Keep real bidirectional
            # sockets and the exact same HTTP/frame handler and assertions.
            self.sock.close()
            self.pair, client = socket.socketpair()
            self.port = 18445
            def connect(target, timeout):
                assert target == ("127.0.0.1", self.port)
                client.settimeout(timeout)
                return client
            self.patch.setattr(socket, "create_connection", connect)
        else:
            self.sock.listen(1)
            self.port = self.sock.getsockname()[1]
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self):
        conn = self.pair or self.sock.accept()[0]
        try:
            conn.settimeout(3.0)
            req_buf = b""
            while b"\r\n\r\n" not in req_buf:
                chunk = conn.recv(4096)
                if not chunk:
                    break
                req_buf += chunk
            self.handler(conn, req_buf)
        finally:
            try:
                conn.close()
            except Exception:
                pass

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass
        self._thread.join(timeout=1.0)
        self.patch.undo()


def test_python39_syntax_and_import_compatibility(e2e_mod):
    assert sys.version_info >= (3, 9)
    source = E2E_SCRIPT_PATH.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(E2E_SCRIPT_PATH))
    assert any(
        isinstance(node, ast.ImportFrom)
        and node.module == "__future__"
        and any(alias.name == "annotations" for alias in node.names)
        for node in tree.body
    ), "e2e-qualification.py must use `from __future__ import annotations` for Python 3.9"

    assert e2e_mod.EXPECTED_ALEMBIC_REVISION == "d5a4a8f4e671"
    for attr in (
        "validate_targets",
        "verify_disposable_stack_preflight",
        "redact_sensitive",
        "register_secret",
        "MinimalWsClient",
        "expect_ws_rejected",
        "psql",
        "main",
    ):
        assert hasattr(e2e_mod, attr)

    # Also verify /usr/bin/python3 (system Python 3.9.6) loads and compiles cleanly without TypeError.
    sys_python = Path("/usr/bin/python3")
    if sys_python.exists():
        proc = subprocess.run(
            [
                str(sys_python),
                "-c",
                (
                    "import importlib.util; "
                    f"spec = importlib.util.spec_from_file_location('e2e', {str(E2E_SCRIPT_PATH)!r}); "
                    "mod = importlib.util.module_from_spec(spec); "
                    "spec.loader.exec_module(mod); "
                    "assert mod.EXPECTED_ALEMBIC_REVISION == 'd5a4a8f4e671'"
                ),
            ],
            text=True,
            capture_output=True,
            timeout=10,
        )
        assert proc.returncode == 0, proc.stderr


@pytest.mark.parametrize(
    "bad_web",
    [
        "",
        "https://pubrush.com",
        "https://api.pubrush.com",
        "http://pubrush.com:8080",
        "https://staging.pubrush.com",
        "http://127.0.0.1.pubrush.com:18445",
        "http://10.0.0.5:18445",
        "https://example.com",
        "ftp://127.0.0.1:18445",
        "http://user:EmbeddedSecret@127.0.0.1:18445",
    ],
)
def test_validate_targets_rejects_production_and_non_loopback_web_urls(e2e_mod, bad_web):
    with pytest.raises(ValueError) as exc_info:
        e2e_mod._check_origin(bad_web)
    assert "EmbeddedSecret" not in str(exc_info.value)


@pytest.mark.parametrize("override", [
    "http://127.0.0.1:18445", "http://localhost:3000", "https://[::1]:18443",
])
def test_even_loopback_overrides_are_forbidden(e2e_mod, monkeypatch, override):
    monkeypatch.setenv("PUBRUSH_E2E_BASE_WEB", override)
    with pytest.raises(RuntimeError, match="External"):
        e2e_mod.validate_targets()


@pytest.mark.parametrize(
    "bad_dsn",
    [
        "",
        "postgresql://u:ProdSecret99@pubrush.com:5432/pubrush_qualif",
        "postgresql://u:ProdSecret99@db.pubrush.com:5432/pubrush_staging",
        "postgresql://u:ProdSecret99@192.168.1.25:5432/pubrush_qualif",
        "postgresql://u:ProdSecret99@127.0.0.1:5432/pubrush",
        "postgresql://u:ProdSecret99@localhost:5432/pubrush_prod",
        "postgresql://u:ProdSecret99@127.0.0.1:5432/postgres",
        "postgresql://u:ProdSecret99@127.0.0.1:5432/template0",
        "postgresql://u:ProdSecret99@127.0.0.1:5432/template1",
        "postgresql://u:ProdSecret99@127.0.0.1:5432/app_primary",
        "postgresql://u:ProdSecret99@127.0.0.1:5432/",
        "postgres://u:ProdSecret99@127.0.0.1:5432/pubrush_qualif",
        "sqlite:///tmp/pubrush_qualif.db",
        "postgresql://u:ProdSecret99@127.0.0.1:5432/pubrush_qualif?host=db.pubrush.com",
        "postgresql://u:ProdSecret99@127.0.0.1:5432/pubrush_qualif?hostaddr=203.0.113.10",
        "postgresql://u:ProdSecret99@127.0.0.1:notaport/pubrush_qualif",
    ],
)
def test_validate_targets_rejects_remote_or_non_disposable_db_dsns_and_redacts_secret(e2e_mod, bad_dsn):
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("PUBRUSH_E2E_DB_DSN", bad_dsn)
        with pytest.raises(RuntimeError, match="External") as exc_info:
            e2e_mod.validate_targets()
        assert "ProdSecret99" not in str(exc_info.value)


@pytest.mark.parametrize("key, value", [
    ("PUBRUSH_E2E_DB_DSN", "postgresql://u:Pass123@127.0.0.1:15434/pubrush_qualif"),
    ("PUBRUSH_E2E_DB_DSN", "postgresql+psycopg://u:Pass123@localhost:15432/pubrush_photo_staging"),
    ("PUBRUSH_E2E_DB_DSN", "postgresql://u:Pass123@[::1]:5432/e2e_sandbox"),
    ("PUBRUSH_E2E_DB_DSN", "postgresql+psycopg://u:Pass123@127.0.0.1:5432/CI_TEST_DB"),
    ("PUBRUSH_E2E_DB_DSN", "postgresql://localhost/test?service=other&dbname=production"),
    ("PUBRUSH_E2E_DB_DSN", "postgresql://localhost/contest"),
    ("PUBRUSH_E2E_BASE_WEB", "https://api.pubrush.com"),
    ("PUBRUSH_E2E_API_PATH", "//other.invalid"),
    ("PUBRUSH_E2E_PROXY_LOG", "/untrusted"),
    ("DATABASE_URL", "postgresql://unused.invalid/production"),
    ("PGHOSTADDR", "192.0.2.1"), ("PGSERVICE", "other"),
])
def test_main_blocks_external_targets_before_io(e2e_mod, monkeypatch, capsys, key, value):
    monkeypatch.setenv(key, value)
    http, sql, start = Mock(), Mock(), Mock()
    monkeypatch.setattr(e2e_mod._HTTP, "open", http)
    monkeypatch.setattr(e2e_mod.subprocess, "check_output", sql)
    monkeypatch.setattr(e2e_mod.subprocess, "run", start)
    assert e2e_mod.main() == 1
    assert not (http.called or sql.called or start.called)
    err = capsys.readouterr().err
    assert "External" in err and value not in err


def owned_stack(mod):
    mod._nonce = "one-time-test-marker"
    mod._db_socket = "/tmp/synthetic-socket"


@pytest.mark.parametrize(
    ("health_resp", "delete_status", "db_responses", "expected_err"),
    [
        (
            (503, {"status": "error"}),
            200,
            {},
            "/health",
        ),
        (
            (200, {"status": "degraded"}),
            200,
            {},
            "/health",
        ),
        (
            (200, {"status": "ok"}),
            404,
            {},
            "/delete-account",
        ),
        (
            (200, {"status": "ok"}),
            200,
            {"current_database": "pubrush"},
            "current_database",
        ),
        (
            (200, {"status": "ok"}),
            200,
            {"current_database": "pubrush_qualif", "alembic_version": "b1c2d3e4f5a6"},
            "alembic_version",
        ),
        (
            (200, {"status": "ok"}),
            200,
            {
                "current_database": "pubrush_qualif",
                "alembic_version": "d5a4a8f4e671",
                "columns": "timer_deadline_at",
            },
            "timer_version",
        ),
    ],
)
def test_preflight_blocks_unhealthy_or_wrong_schema_before_any_write(
    e2e_mod, monkeypatch, health_resp, delete_status, db_responses, expected_err
):
    owned_stack(e2e_mod)
    writes = []

    def fake_http_json(method, url, body=None, token=None):
        if method != "GET":
            writes.append((method, url))
        return health_resp

    def fake_http_get_status(url):
        return delete_status

    def fake_psql(sql):
        upper = sql.upper()
        if any(kw in upper for kw in ("INSERT", "UPDATE", "DELETE", "DROP", "ALTER")):
            writes.append(("SQL_WRITE", sql))
        if "CURRENT_DATABASE" in upper:
            return db_responses.get("current_database", "pubrush_qualif")
        if "ALEMBIC_VERSION" in upper:
            return db_responses.get("alembic_version", "d5a4a8f4e671")
        if "INFORMATION_SCHEMA.COLUMNS" in upper:
            return db_responses.get("columns", "timer_deadline_at\ntimer_version")
        raise AssertionError(f"Unexpected SQL in preflight: {sql}")

    monkeypatch.setattr(e2e_mod, "BASE_WEB", "http://127.0.0.1:18445")
    monkeypatch.setattr(e2e_mod, "BASE_API", "http://127.0.0.1:18445/api-proxy")

    monkeypatch.setattr(e2e_mod, "http_json", fake_http_json)
    monkeypatch.setattr(e2e_mod, "http_get_status", fake_http_get_status)
    monkeypatch.setattr(e2e_mod, "psql", fake_psql)
    monkeypatch.setattr(
        e2e_mod,
        "register_and_login",
        lambda *a, **kw: writes.append(("REGISTER", a)),
    )

    with pytest.raises(RuntimeError):
        e2e_mod.run_e2e()
    assert writes == []

    with pytest.raises(RuntimeError) as exc_info:
        e2e_mod.verify_disposable_stack_preflight()
    assert expected_err in str(exc_info.value)


@pytest.mark.parametrize("mismatch", [None, "no_proof", "database", "cluster", "nonce", "sql_nonce"])
def test_preflight_requires_run_specific_identity(e2e_mod, monkeypatch, mismatch):
    owned_stack(e2e_mod)
    proof = {"database": "pubrush_qualif", "cluster": "1234", "nonce": e2e_mod._nonce}
    if mismatch in proof:
        proof[mismatch] = "other"
    if mismatch == "no_proof":
        proof = {"status": "ok"}

    def get(method, url):
        assert method == "GET"
        return (200, proof) if url.endswith("/identity") else (200, {"status": "ok"})

    def sql(query):
        assert query.startswith("SELECT ")
        for part, result in [
            ("current_database", "pubrush_qualif"), ("alembic_version", "d5a4a8f4e671"),
            ("information_schema.columns", "timer_deadline_at\ntimer_version"),
            ("pg_control_system", "1234"),
            ("current_setting", "other" if mismatch == "sql_nonce" else e2e_mod._nonce),
        ]:
            if part in query:
                return result
        pytest.fail("unrecognized SQL")

    monkeypatch.setattr(e2e_mod, "http_json", get)
    monkeypatch.setattr(e2e_mod, "http_get_status", lambda u: 200)
    monkeypatch.setattr(e2e_mod, "psql", sql)
    register = Mock()
    monkeypatch.setattr(e2e_mod, "register_and_login", register)
    if mismatch:
        with pytest.raises(RuntimeError, match="identity mismatch"):
            e2e_mod.run_e2e()
        assert not e2e_mod._verified and not register.called
    else:
        res = e2e_mod.verify_disposable_stack_preflight()
        assert e2e_mod._verified
        assert res["db_name"] == "pubrush_qualif"
        assert res["alembic_revision"] == "d5a4a8f4e671"
        assert res["columns"] == ["timer_deadline_at", "timer_version"]


def test_read_only_until_verified_and_no_dsn_in_argv(e2e_mod, monkeypatch):
    check = Mock(return_value="1")
    monkeypatch.setattr(e2e_mod.subprocess, "check_output", check)
    with pytest.raises(RuntimeError, match="No disposable"):
        e2e_mod.verify_disposable_stack_preflight()
    owned_stack(e2e_mod)
    with pytest.raises(RuntimeError, match="before identity"):
        e2e_mod.http_json("POST", e2e_mod.BASE_API + "/register")
    with pytest.raises(RuntimeError, match="before identity"):
        e2e_mod.psql("UPDATE barathon_stops SET timer_version = 1")
    assert not check.called
    monkeypatch.setenv("PGPASSWORD", "Pass123")
    monkeypatch.setenv("PGHOSTADDR", "192.0.2.1")
    assert e2e_mod.psql("SELECT 1") == "1"
    args, kwargs = check.call_args
    assert args[0] == ["psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1"]
    assert "default_transaction_read_only=on" in kwargs["env"]["PGOPTIONS"]
    assert kwargs["env"]["PGHOST"] == e2e_mod._db_socket
    assert "Pass123" not in str(kwargs) and "PGHOSTADDR" not in kwargs["env"]


@pytest.mark.parametrize("target", ["https://api.pubrush.com", "http://127.0.0.1:5432"])
def test_no_redirect_or_foreign_browser_request(e2e_mod, target):
    request = e2e_mod.urllib.request.Request(e2e_mod.BASE_API + "/health")
    with pytest.raises(RuntimeError, match="redirect refused"):
        e2e_mod._NoRedirect().http_error_302(request, None, 302, "Found", {"location": target})
    route = Mock()
    route.request.url = target
    e2e_mod._guard_browser(route)
    assert route.abort.called and not route.fetch.called
    route.request.url = e2e_mod.BASE_WEB + "/delete-account"
    route.fetch.return_value.status = 307
    with pytest.raises(RuntimeError, match="redirect refused"):
        e2e_mod._guard_browser(route)
    route.fetch.assert_called_once_with(max_redirects=0)
    assert not route.fulfill.called


def test_invitation_errors_redacted_before_and_after_registration(e2e_mod):
    for code in ("RUSH-ABCD", "ABCD99"):
        sample = (f"/join/{code} /barathons/by-code/{code} pubrush_guest_{code} "
                  f"join_code='{code}' ?code={code} " + json.dumps({"join_code": code}))
        assert code not in e2e_mod.redact_sensitive(sample)
        e2e_mod.register_secret(code)
        assert code not in e2e_mod.redact_sensitive("error " + code)


def test_redact_sensitive_scrubs_all_secret_patterns(e2e_mod):
    e2e_mod.register_secret("RuntimeOpaqueSecret_777")
    sample = (
        f"jwt={SYNTHETIC_JWT} "
        "Authorization: Bearer bearer_secret_val_123 "
        "ws=/api-proxy/ws/barathons/1?token=qs_secret_456&foo=1 "
        "encoded=token%3Dencoded_secret_789%26bar "
        'json={"access_token": "json_acc_111", "token": "json_tok_222", "password": "json_pw_333"} '
        "py={'access_token': 'py_acc_444', 'password': 'py_pw_555'} "
        "dsn1=postgresql://qualif_u:DsnPass!1@127.0.0.1:15434/pubrush_qualif "
        "dsn2=postgresql+psycopg://qualif_u:DsnPass!2@localhost:15432/pubrush_staging "
        'pubrush_guest_CODE99={"user_id":12,"token":"guest_blob_tok"} '
        'pubrush_token="del_blob_tok" '
        "extra=RuntimeOpaqueSecret_777"
    )
    redacted = e2e_mod.redact_sensitive(sample)
    for secret in (
        SYNTHETIC_JWT,
        "bearer_secret_val_123",
        "qs_secret_456",
        "encoded_secret_789",
        "json_acc_111",
        "json_tok_222",
        "json_pw_333",
        "py_acc_444",
        "py_pw_555",
        "DsnPass!1",
        "DsnPass!2",
        "guest_blob_tok",
        "del_blob_tok",
        "RuntimeOpaqueSecret_777",
    ):
        assert secret not in redacted, f"Secret leaked in redacted output: {secret} -> {redacted}"
    assert "[REDACTED]" in redacted


@pytest.mark.parametrize(
    "exc_factory",
    [
        lambda dsn: subprocess.CalledProcessError(
            returncode=2,
            cmd=["psql", dsn, "-tAc", "SELECT 1;"],
            output=f"psql: error connecting to {dsn}: password authentication failed for SecretDbPass!88",
        ),
        lambda dsn: subprocess.CalledProcessError(
            returncode=2,
            cmd=["psql", dsn, "-tAc", "SELECT 1;"],
            output="",
            stderr=f"FATAL: password authentication failed on {dsn} (SecretDbPass!88)",
        ),
        lambda dsn: subprocess.TimeoutExpired(
            cmd=["psql", dsn, "-tAc", "SELECT 1;"],
            timeout=10,
        ),
        lambda dsn: OSError(f"cannot invoke psql with {dsn}"),
    ],
)
def test_psql_errors_never_leak_dsn_or_password(e2e_mod, monkeypatch, exc_factory):
    dsn = "postgresql://qualif:SecretDbPass!88@127.0.0.1:15434/pubrush_qualif"
    owned_stack(e2e_mod)

    def boom(*args, **kwargs):
        raise exc_factory(dsn)

    monkeypatch.setattr(e2e_mod.subprocess, "check_output", boom)

    with pytest.raises(RuntimeError) as exc_info:
        e2e_mod.psql("SELECT 1;")

    exc = exc_info.value
    assert exc.__cause__ is None
    assert exc.__suppress_context__ is True
    rendered = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    assert "SecretDbPass!88" not in str(exc)
    assert "SecretDbPass!88" not in rendered
    assert dsn not in rendered


def test_register_and_login_and_main_redact_errors(e2e_mod, monkeypatch, capsys):
    monkeypatch.setattr(e2e_mod, "BASE_API", "http://127.0.0.1:18445/api-proxy")
    monkeypatch.setattr(
        e2e_mod,
        "http_json",
        lambda method, url, body=None, token=None: (
            (201, {"id": 1})
            if url.endswith("/register")
            else (500, {"detail": "err", "access_token": SYNTHETIC_JWT, "password": "PwSecret!77"})
        ),
    )
    with pytest.raises(AssertionError) as exc_info:
        e2e_mod.register_and_login("a@example.test", "UserA", "PwSecret!77")
    assert SYNTHETIC_JWT not in str(exc_info.value)
    assert "PwSecret!77" not in str(exc_info.value)

    # Also verify main() catches uncaught exception and prints only redacted failure text
    secret_dsn = "postgresql://u:MainDsnSecret!@127.0.0.1:15434/pubrush_qualif"


    def raise_with_secrets():
        raise RuntimeError(
            f"boom jwt={SYNTHETIC_JWT} dsn={secret_dsn} "
            'pubrush_guest_XYZ={"user_id":5,"token":"GuestLeak_99"}'
        )

    monkeypatch.setattr(e2e_mod, "disposable_stack", raise_with_secrets)
    rc = e2e_mod.main()
    assert rc == 1
    out = capsys.readouterr()
    for leaked in (SYNTHETIC_JWT, "MainDsnSecret!", secret_dsn, "GuestLeak_99"):
        assert leaked not in out.err
        assert leaked not in out.out
    assert "[REDACTED]" in out.err


def test_minimal_ws_client_redacts_token_and_messages_on_errors(e2e_mod, monkeypatch):
    def reject_403(conn, req_bytes):
        conn.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")

    srv = _LoopbackWsServer(reject_403)
    try:
        monkeypatch.setattr(e2e_mod, "WEB_SCHEME", "http")
        monkeypatch.setattr(e2e_mod, "WEB_HOST", "127.0.0.1")
        monkeypatch.setattr(e2e_mod, "WEB_PORT", srv.port)

        secret_path = f"/api-proxy/ws/barathons/9?token={SYNTHETIC_JWT}"
        with pytest.raises(RuntimeError) as exc_info:
            e2e_mod.MinimalWsClient(secret_path)
        assert SYNTHETIC_JWT not in str(exc_info.value)
        assert "[REDACTED]" in str(exc_info.value)
    finally:
        srv.close()

    def send_secret_msg_then_stay_open(conn, req_bytes):
        conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
        payload = json.dumps({"type": "OTHER", "token": "MsgSecret_555", "jwt": SYNTHETIC_JWT}).encode("utf-8")
        conn.sendall(_ws_frame(0x1, payload))
        # Keep open briefly until client closes
        try:
            conn.recv(1024)
        except Exception:
            pass

    srv2 = _LoopbackWsServer(send_secret_msg_then_stay_open)
    try:
        monkeypatch.setattr(e2e_mod, "WEB_PORT", srv2.port)
        ws = e2e_mod.MinimalWsClient(f"/api-proxy/ws/barathons/9?token={SYNTHETIC_JWT}")
        try:
            with pytest.raises(AssertionError) as exc_info:
                ws.wait_for_message(lambda m: m.get("type") == "NEVER", timeout_s=0.25)
            msg = str(exc_info.value)
            assert SYNTHETIC_JWT not in msg
            assert "MsgSecret_555" not in msg
        finally:
            ws.close()
    finally:
        srv2.close()


@pytest.mark.parametrize(
    ("server_mode", "should_pass", "expected_code"),
    [
        ("close_1008", True, 1008),
        ("http_401", True, None),
        ("http_403", True, None),
        ("close_1000", False, 1000),
        ("close_1006", False, 1006),
        ("close_empty", False, None),
        ("eof_no_frame", False, None),
        ("http_500_with_4030", False, None),
    ],
)
def test_minimal_ws_and_expect_ws_rejected_enforce_strict_1008_or_401_403(
    e2e_mod, monkeypatch, server_mode, should_pass, expected_code
):
    def handler(conn, req_bytes):
        if server_mode == "http_401":
            conn.sendall(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n")
            return
        if server_mode == "http_403":
            conn.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            return
        if server_mode == "http_500_with_4030":
            conn.sendall(b"HTTP/1.1 500 Internal Error 4030\r\nContent-Length: 0\r\n\r\n")
            return

        conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
        if server_mode == "close_1008":
            conn.sendall(_ws_frame(0x8, struct.pack("!H", 1008) + b"revoked"))
        elif server_mode == "close_1000":
            conn.sendall(_ws_frame(0x8, struct.pack("!H", 1000) + b"normal"))
        elif server_mode == "close_1006":
            conn.sendall(_ws_frame(0x8, struct.pack("!H", 1006) + b"abnormal"))
        elif server_mode == "close_empty":
            conn.sendall(_ws_frame(0x8, b""))
        elif server_mode == "eof_no_frame":
            pass

    # First verify MinimalWsClient.wait_for_close exact close_code parsing on accepted sockets
    if not server_mode.startswith("http_"):
        srv_raw = _LoopbackWsServer(handler)
        try:
            monkeypatch.setattr(e2e_mod, "WEB_SCHEME", "http")
            monkeypatch.setattr(e2e_mod, "WEB_HOST", "127.0.0.1")
            monkeypatch.setattr(e2e_mod, "WEB_PORT", srv_raw.port)
            ws = e2e_mod.MinimalWsClient(f"/api-proxy/ws/barathons/1?token={SYNTHETIC_JWT}")
            try:
                assert ws.wait_for_close(timeout_s=2.0) == expected_code
            finally:
                ws.close()
        finally:
            srv_raw.close()

    # Now verify expect_ws_rejected behavior
    srv = _LoopbackWsServer(handler)
    try:
        monkeypatch.setattr(e2e_mod, "WEB_SCHEME", "http")
        monkeypatch.setattr(e2e_mod, "WEB_HOST", "127.0.0.1")
        monkeypatch.setattr(e2e_mod, "WEB_PORT", srv.port)
        path = f"/api-proxy/ws/barathons/1?token={SYNTHETIC_JWT}"
        if should_pass:
            res = e2e_mod.expect_ws_rejected(path, timeout_s=2.0)
            assert SYNTHETIC_JWT not in res
        else:
            with pytest.raises(AssertionError) as exc_info:
                e2e_mod.expect_ws_rejected(path, timeout_s=2.0)
            assert SYNTHETIC_JWT not in str(exc_info.value)
    finally:
        srv.close()


def test_http_json_and_ws_client_refuse_production_and_redact_network_errors(e2e_mod, monkeypatch):
    with pytest.raises(ValueError):
        e2e_mod.http_json("GET", "https://pubrush.com/health")

    def boom_urlopen(req, timeout=10):
        raise urllib.error.URLError(f"tunnel failed for token={SYNTHETIC_JWT}")

    monkeypatch.setattr(e2e_mod._HTTP, "open", boom_urlopen)
    with pytest.raises(RuntimeError) as exc_info:
        e2e_mod.http_json("GET", f"http://127.0.0.1:18445/health?token={SYNTHETIC_JWT}")
    assert SYNTHETIC_JWT not in str(exc_info.value)
    assert "[REDACTED]" in str(exc_info.value)

    with pytest.raises(RuntimeError):
        e2e_mod.MinimalWsClient("/api-proxy/ws/barathons/1", host="pubrush.com", port=443)
    with pytest.raises(RuntimeError):
        e2e_mod.MinimalWsClient("/api-proxy/ws/barathons/1", host="10.0.0.5", port=8000)


def test_scenario_1_and_2_verify_ws_close_code_1008_and_redact_asserts():
    source = E2E_SCRIPT_PATH.read_text(encoding="utf-8")

    # Scenario 1 intercepts window.WebSocket in guest_ctx.add_init_script and asserts 1008
    assert "window.__qualifWsCloses = []" in source
    assert "new Proxy(OrigWebSocket" in source
    assert 'ws.addEventListener("close"' in source
    assert "code: ev.code" in source
    assert "wasClean: ev.wasClean" in source
    assert 'assert [c["code"] for c in ws_closes] == [1008]' in source

    # Scenario 2 asserts 1008 on both /ws/me and /ws/barathons/{id}
    assert "me_close_code = jet_me_ws.wait_for_close(timeout_s=6.0)" in source
    assert "assert me_close_code == 1008" in source
    assert "bar_close_code = jet_bar_ws.wait_for_close(timeout_s=6.0)" in source
    assert "assert bar_close_code == 1008" in source

    # Sensitive values are never formatted raw into storage/ws assertions
    assert "got: {storage_after}" not in source
    assert "got: {tok_after}" not in source
    assert '"url": redact_sensitive(ws.url)' in source


def test_launcher_owns_one_private_socket_and_cleans_up_on_failure(e2e_mod, monkeypatch):
    commands, children = [], []

    def run(argv, **kwargs):
        commands.append((argv, kwargs["env"]))
        if argv[0] == "initdb":
            Path(argv[2]).mkdir()

    def start(argv, **kwargs):
        child = Mock()
        child.poll.return_value = None
        children.append((argv, kwargs["env"], child))
        return child

    monkeypatch.setattr(e2e_mod.sys, "argv", ["e2e-qualification.py"])
    monkeypatch.setattr(e2e_mod.os, "getuid", lambda: 10000)
    monkeypatch.setattr(e2e_mod.Path, "cwd", lambda: Path("/suite/backend"))
    monkeypatch.setattr(e2e_mod.socket, "if_nameindex", lambda: [(1, "lo")])
    monkeypatch.setattr(e2e_mod.subprocess, "run", run)
    monkeypatch.setattr(e2e_mod.subprocess, "Popen", start)
    monkeypatch.setattr(e2e_mod, "http_get_status", lambda url: 200)
    with pytest.raises(RuntimeError, match="simulated scenario failure"):
        with e2e_mod.disposable_stack():
            work = Path(e2e_mod._db_socket)
            config = (work / "data/postgresql.conf").read_text()
            assert "listen_addresses = ''" in config
            assert e2e_mod._nonce in config
            assert f"unix_socket_directories = '{work}'" in config
            assert [cmd[0] for cmd, _ in commands] == ["initdb", "pg_ctl", "createdb", "python"]
            assert commands[2][0][2] == str(work)
            uri = commands[3][1]["DATABASE_URL"]
            assert uri == f"postgresql+psycopg://pubrush@/pubrush_qualif?host={work}"
            assert children[0][1]["DATABASE_URL"] == uri
            for argv, env, _ in children:
                assert e2e_mod._nonce not in str((argv, env))
                assert uri not in str(argv)
            assert not e2e_mod._verified
            raise RuntimeError("simulated scenario failure")
    assert len(children) == 3 and all(child.terminate.called for _, _, child in children)
    assert commands[-1][0][-1] == "stop"
    assert not work.exists() and not e2e_mod._nonce and not e2e_mod._db_socket
    assert not e2e_mod._verified


def test_chromium_context_enforces_origin_and_disables_service_workers(e2e_mod):
    browser = Mock()
    ctx = e2e_mod._browser_context(browser, permissions=["geolocation"])
    browser.new_context.assert_called_once_with(service_workers="block", permissions=["geolocation"])
    ctx.add_init_script.assert_called_once()
    assert "onLine" in ctx.add_init_script.call_args.args[0]
    ctx.route.assert_called_once_with("**/*", e2e_mod._guard_browser)
    route = Mock()
    route.request.url = e2e_mod.BASE_WEB + "/join/RUSH-ABCD"
    route.fetch.return_value.status = 200
    route.fetch.return_value.headers = {}
    e2e_mod._guard_browser(route)
    assert "ws://127.0.0.1:18445" in route.fulfill.call_args.kwargs["headers"]["content-security-policy"]


def test_network_isolated_accepts_inactive_kernel_tunnels_and_rejects_active_or_external_ifaces(
    e2e_mod, monkeypatch, tmp_path
):
    monkeypatch.setattr(e2e_mod, "_SYS_NET_DIR", tmp_path)

    # 1. Pure loopback-only namespace passes
    monkeypatch.setattr(e2e_mod.socket, "if_nameindex", lambda: [(1, "lo")])
    assert e2e_mod._network_isolated() is True

    # 2. Missing lo fails closed
    monkeypatch.setattr(e2e_mod.socket, "if_nameindex", lambda: [(2, "tunl0")])
    assert e2e_mod._network_isolated() is False

    # 3. Inactive kernel fallback tunnels (IFF_UP=0, IFF_RUNNING=0, operstate=down) pass
    tunnels = ["tunl0", "gre0", "gretap0", "erspan0", "ip_vti0", "ip6_vti0", "sit0", "ip6tnl0", "ip6gre0"]
    for name in tunnels:
        d = tmp_path / name
        d.mkdir()
        (d / "flags").write_text("0x80\n", encoding="ascii")
        (d / "operstate").write_text("down\n", encoding="ascii")
    monkeypatch.setattr(
        e2e_mod.socket,
        "if_nameindex",
        lambda: [(1, "lo")] + [(idx + 2, n) for idx, n in enumerate(tunnels)],
    )
    assert e2e_mod._network_isolated() is True

    # 4. Any non-tunnel interface (even if down!) is rejected
    eth0 = tmp_path / "eth0"
    eth0.mkdir()
    (eth0 / "flags").write_text("0x1002\n", encoding="ascii")
    (eth0 / "operstate").write_text("down\n", encoding="ascii")
    monkeypatch.setattr(e2e_mod.socket, "if_nameindex", lambda: [(1, "lo"), (2, "eth0")])
    assert e2e_mod._network_isolated() is False

    # 5. Kernel tunnel marked UP or RUNNING or non-down operstate is rejected
    (tmp_path / "tunl0" / "flags").write_text("0x81\n", encoding="ascii")
    monkeypatch.setattr(e2e_mod.socket, "if_nameindex", lambda: [(1, "lo"), (2, "tunl0")])
    assert e2e_mod._network_isolated() is False

    (tmp_path / "tunl0" / "flags").write_text("0x80\n", encoding="ascii")
    (tmp_path / "tunl0" / "operstate").write_text("unknown\n", encoding="ascii")
    assert e2e_mod._network_isolated() is False

    # 6. Missing sysfs metadata fails closed
    (tmp_path / "tunl0" / "flags").unlink()
    assert e2e_mod._network_isolated() is False


def test_en_direct_selector_uses_exact_match_and_lna_flag_is_scoped_to_disposable_browser():
    source = E2E_SCRIPT_PATH.read_text(encoding="utf-8")
    assert 'get_by_text("En direct")' not in source
    assert source.count('get_by_text("En direct", exact=True)') == 2
    assert "--disable-features=LocalNetworkAccessChecks" in source
    run_sh = (E2E_SCRIPT_PATH.parent / "run-e2e.sh").read_text(encoding="utf-8")
    assert "--network none" in run_sh
