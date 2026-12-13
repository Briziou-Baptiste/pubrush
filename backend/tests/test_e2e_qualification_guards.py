from __future__ import annotations

import ast
import importlib.util
import io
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
def e2e_mod():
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
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(1)
        self.port = self.sock.getsockname()[1]
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self):
        conn, _ = self.sock.accept()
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
    valid_dsn = "postgresql://qualif:Pass123@127.0.0.1:15434/pubrush_qualif"
    with pytest.raises((ValueError, RuntimeError)) as exc_info:
        e2e_mod.validate_targets(base_web=bad_web, db_dsn=valid_dsn)
    assert "EmbeddedSecret" not in str(exc_info.value)


@pytest.mark.parametrize(
    "good_web",
    [
        "http://127.0.0.1:18445",
        "http://localhost:3000",
        "https://[::1]:18443",
    ],
)
def test_validate_targets_accepts_loopback_web_urls(e2e_mod, good_web):
    res = e2e_mod.validate_targets(
        base_web=good_web,
        db_dsn="postgresql://qualif:Pass123@127.0.0.1:15434/pubrush_qualif",
    )
    assert res["web_host"] in {"127.0.0.1", "localhost", "::1"}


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
    with pytest.raises((ValueError, RuntimeError)) as exc_info:
        e2e_mod.validate_targets(base_web="http://127.0.0.1:18445", db_dsn=bad_dsn)
    assert "ProdSecret99" not in str(exc_info.value)


@pytest.mark.parametrize(
    ("raw_dsn", "expected_scheme", "expected_db"),
    [
        (
            "postgresql://u:Pass123@127.0.0.1:15434/pubrush_qualif",
            "postgresql://",
            "pubrush_qualif",
        ),
        (
            "postgresql+psycopg://u:Pass123@localhost:15432/pubrush_photo_staging",
            "postgresql://",
            "pubrush_photo_staging",
        ),
        (
            "postgresql://u:Pass123@[::1]:5432/e2e_sandbox",
            "postgresql://",
            "e2e_sandbox",
        ),
        (
            "postgresql+psycopg://u:Pass123@127.0.0.1:5432/CI_TEST_DB",
            "postgresql://",
            "CI_TEST_DB",
        ),
    ],
)
def test_validate_targets_normalizes_disposable_dsns(e2e_mod, raw_dsn, expected_scheme, expected_db):
    res = e2e_mod.validate_targets(base_web="http://127.0.0.1:18445", db_dsn=raw_dsn)
    assert str(res["db_dsn"]).startswith(expected_scheme)
    assert res["db_name"] == expected_db


def test_main_blocks_production_targets_before_any_http_or_sql_write(e2e_mod, monkeypatch, capsys):
    http_calls = []
    sql_calls = []

    def fail_urlopen(*args, **kwargs):
        http_calls.append(args)
        raise AssertionError("HTTP must not be called for production target")

    def fail_psql(*args, **kwargs):
        sql_calls.append(args)
        raise AssertionError("psql must not be called for production target")

    monkeypatch.setattr(e2e_mod.urllib.request, "urlopen", fail_urlopen)
    monkeypatch.setattr(e2e_mod.subprocess, "check_output", fail_psql)

    # 1. Production web target
    monkeypatch.setattr(e2e_mod, "BASE_WEB", "https://api.pubrush.com")
    monkeypatch.setattr(e2e_mod, "BASE_API", "https://api.pubrush.com/api-proxy")
    monkeypatch.setattr(e2e_mod, "DB_DSN", "postgresql://u:TopSecretPass@127.0.0.1:15434/pubrush_qualif")
    rc = e2e_mod.main()
    assert rc != 0
    assert http_calls == []
    assert sql_calls == []
    captured = capsys.readouterr()
    assert "TopSecretPass" not in captured.err + captured.out

    # 2. Production DB target
    monkeypatch.setattr(e2e_mod, "BASE_WEB", "http://127.0.0.1:18445")
    monkeypatch.setattr(e2e_mod, "BASE_API", "http://127.0.0.1:18445/api-proxy")
    monkeypatch.setattr(e2e_mod, "DB_DSN", "postgresql://u:TopSecretPass2@pubrush.com:5432/pubrush")
    rc2 = e2e_mod.main()
    assert rc2 != 0
    assert http_calls == []
    assert sql_calls == []
    captured2 = capsys.readouterr()
    assert "TopSecretPass2" not in captured2.err + captured2.out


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
    monkeypatch.setattr(e2e_mod, "DB_DSN", "postgresql://u:Pass123@127.0.0.1:15434/pubrush_qualif")
    monkeypatch.setattr(e2e_mod, "http_json", fake_http_json)
    monkeypatch.setattr(e2e_mod, "http_get_status", fake_http_get_status)
    monkeypatch.setattr(e2e_mod, "psql", fake_psql)
    monkeypatch.setattr(
        e2e_mod,
        "register_and_login",
        lambda *a, **kw: writes.append(("REGISTER", a)),
    )

    rc = e2e_mod.main()
    assert rc != 0
    assert writes == []

    with pytest.raises(RuntimeError) as exc_info:
        e2e_mod.verify_disposable_stack_preflight()
    assert expected_err in str(exc_info.value)


def test_preflight_passes_when_disposable_stack_is_healthy(e2e_mod, monkeypatch):
    monkeypatch.setattr(e2e_mod, "BASE_WEB", "http://127.0.0.1:18445")
    monkeypatch.setattr(e2e_mod, "BASE_API", "http://127.0.0.1:18445/api-proxy")
    monkeypatch.setattr(e2e_mod, "DB_DSN", "postgresql+psycopg://u:Pass123@127.0.0.1:15434/pubrush_qualif")
    monkeypatch.setattr(e2e_mod, "http_json", lambda m, u, **kw: (200, {"status": "ok"}))
    monkeypatch.setattr(e2e_mod, "http_get_status", lambda u: 200)

    def fake_psql(sql):
        if "current_database" in sql:
            return "pubrush_qualif"
        if "alembic_version" in sql:
            return "d5a4a8f4e671"
        if "information_schema.columns" in sql:
            return "timer_deadline_at\ntimer_version"
        raise AssertionError(sql)

    monkeypatch.setattr(e2e_mod, "psql", fake_psql)
    res = e2e_mod.verify_disposable_stack_preflight()
    assert res["db_name"] == "pubrush_qualif"
    assert res["alembic_revision"] == "d5a4a8f4e671"
    assert res["columns"] == ["timer_deadline_at", "timer_version"]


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
    monkeypatch.setattr(e2e_mod, "DB_DSN", dsn)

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
    monkeypatch.setattr(e2e_mod, "DB_DSN", secret_dsn)

    def raise_with_secrets():
        raise RuntimeError(
            f"boom jwt={SYNTHETIC_JWT} dsn={secret_dsn} "
            'pubrush_guest_XYZ={"user_id":5,"token":"GuestLeak_99"}'
        )

    monkeypatch.setattr(e2e_mod, "run_e2e", raise_with_secrets)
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

    monkeypatch.setattr(e2e_mod.urllib.request, "urlopen", boom_urlopen)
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
