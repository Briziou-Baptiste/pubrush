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

import base64
import json
import os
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

from playwright.sync_api import sync_playwright

BASE_WEB = os.environ.get("PUBRUSH_E2E_BASE_WEB", "http://127.0.0.1:18445").rstrip("/")
API_PATH = os.environ.get("PUBRUSH_E2E_API_PATH", "/api-proxy").rstrip("/")
BASE_API = f"{BASE_WEB}{API_PATH}"
DB_DSN = os.environ.get("PUBRUSH_E2E_DB_DSN", "").strip()
CHROME_PATH = os.environ.get("PUBRUSH_E2E_CHROME_PATH", "").strip() or None
PROXY_LOG = os.environ.get("PUBRUSH_E2E_PROXY_LOG", "").strip() or None

PARSED_WEB = urllib.parse.urlparse(BASE_WEB)
WEB_HOST = PARSED_WEB.hostname or "127.0.0.1"
WEB_PORT = PARSED_WEB.port or (443 if PARSED_WEB.scheme == "https" else 80)


def ephemeral_password() -> str:
    return f"Qualif!{secrets.token_urlsafe(12)}9aA"


def http_json(method: str, url: str, body=None, token: str | None = None):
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
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return exc.code, parsed


def psql(sql: str) -> str:
    if not DB_DSN:
        raise RuntimeError("PUBRUSH_E2E_DB_DSN must be set to an isolated staging PostgreSQL DSN")
    out = subprocess.check_output(
        ["psql", DB_DSN, "-tAc", sql],
        text=True,
        timeout=10,
    )
    return out.strip()


class MinimalWsClient:
    """Minimal RFC 6455 WebSocket client over loopback TCP for organizer/peer checks."""

    def __init__(self, path_and_query: str):
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        sock = socket.create_connection((WEB_HOST, WEB_PORT), timeout=5)
        req = (
            f"GET {path_and_query} HTTP/1.1\r\n"
            f"Host: {WEB_HOST}:{WEB_PORT}\r\n"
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
                raise RuntimeError(f"WS handshake closed early: {buf!r}")
            buf += chunk
        header_bytes, rest = buf.split(b"\r\n\r\n", 1)
        status_line = header_bytes.split(b"\r\n", 1)[0].decode("ascii", errors="replace")
        if "101" not in status_line:
            sock.close()
            raise RuntimeError(f"WS handshake rejected: {status_line}")
        self.sock = sock
        self.sock.settimeout(0.2)
        self.rx_buf = bytearray(rest)
        self.messages = []
        self.close_code = None
        self.closed = False
        self._stop = False
        self._lock = threading.Lock()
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
                    if len(payload) >= 2:
                        self.close_code = struct.unpack("!H", bytes(payload[:2]))[0]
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
            self.closed = True
        finally:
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
        raise AssertionError(f"Timeout waiting for WS message; received={self.messages}")

    def wait_for_close(self, timeout_s: float = 6.0):
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            if self.closed:
                return self.close_code
            time.sleep(0.05)
        raise AssertionError("Timeout waiting for WS close")

    def close(self):
        self._stop = True
        try:
            self.sock.close()
        except Exception:
            pass


def expect_ws_rejected(path_and_query: str, timeout_s: float = 6.0) -> str:
    try:
        ws = MinimalWsClient(path_and_query)
    except RuntimeError as exc:
        msg = str(exc)
        assert "403" in msg or "401" in msg, f"Expected 403/401 WS handshake rejection, got: {msg}"
        return f"handshake_rejected:{msg}"
    try:
        code = ws.wait_for_close(timeout_s=timeout_s)
        assert code == 1008, f"Expected WS close code 1008, got {code}"
        return f"closed:{code}"
    finally:
        ws.close()


def register_and_login(email: str, username: str, password: str):
    code, reg = http_json(
        "POST",
        f"{BASE_API}/register",
        {"email": email, "username": username, "password": password},
    )
    assert code in (200, 201), f"Register failed ({code}): {reg}"
    code, login = http_json(
        "POST",
        f"{BASE_API}/login",
        {"email": email, "password": password},
    )
    assert code == 200, f"Login failed ({code}): {login}"
    token = login["access_token"]
    code, me = http_json("GET", f"{BASE_API}/me", token=token)
    assert code == 200, f"/me failed ({code}): {me}"
    return me["id"], token


def main() -> int:
    if not DB_DSN:
        print("ERROR: PUBRUSH_E2E_DB_DSN must be set to an isolated staging PostgreSQL DSN.", file=sys.stderr)
        return 2

    ts = int(time.time())
    orga_id, orga_token = register_and_login(
        f"orga_{ts}@example.test", f"Orga_{ts}", ephemeral_password()
    )
    print(f"[1/4] Registered Organizer id={orga_id}")

    status, barathon = http_json(
        "POST",
        f"{BASE_API}/barathons",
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
    assert status == 201, f"Create barathon failed ({status}): {barathon}"
    barathon_id = barathon["id"]
    join_code = barathon["join_code"]
    stop1_id = barathon["stops"][0]["id"]
    stop2_id = barathon["stops"][1]["id"]

    status, started = http_json("POST", f"{BASE_API}/barathons/{barathon_id}/start", token=orga_token)
    assert status == 200 and started["status"] == "started", f"Start failed: {started}"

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
            })();
        """)
        guest_page = guest_ctx.new_page()

        ws_events = []

        def on_ws(ws):
            record = {"url": ws.url, "sent": [], "received": [], "closed": False}
            ws_events.append(record)
            ws.on("framesent", lambda payload: record["sent"].append(payload))
            ws.on("framereceived", lambda payload: record["received"].append(payload))
            ws.on("close", lambda: record.__setitem__("closed", True))

        guest_page.on("websocket", on_ws)
        guest_page.goto(f"{BASE_WEB}/join/{join_code}", wait_until="domcontentloaded")
        guest_page.get_by_placeholder("Ex : Sophie, Thomas, Alex…").fill("SophieChrome")
        guest_page.locator("button[type='submit']").click()
        guest_page.get_by_text("En direct").first.wait_for(timeout=15000)

        storage_raw = guest_page.evaluate(
            "(code) => window.localStorage.getItem('pubrush_guest_' + code)", join_code
        )
        assert storage_raw, "Expected guest session in localStorage"
        guest_session = json.loads(storage_raw)
        guest_user_id = guest_session["user_id"]
        guest_token = guest_session["token"]
        assert "latitude" not in storage_raw and "longitude" not in storage_raw

        code, orga_view = http_json("GET", f"{BASE_API}/barathons/{barathon_id}", token=orga_token)
        assert code == 200
        participant_ids = [pt["user"]["id"] for pt in orga_view["participants"]]
        assert guest_user_id in participant_ids, f"Guest missing from participants: {orga_view['participants']}"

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
            f"{BASE_API}/barathons/{barathon_id}/participants/{guest_user_id}",
            token=orga_token,
        )
        assert code == 200, f"DELETE participant failed ({code}): {del_res}"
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
        assert storage_after is None, f"Guest session should be removed after revocation, got: {storage_after}"
        assert len(ws_events) == 1 and ws_events[0]["closed"], f"Expected single WS closed without reconnect: {ws_events}"

        guest_ctx.set_geolocation({"latitude": 48.8620, "longitude": 2.3400, "accuracy": 5})
        time.sleep(1.2)
        loc_frames_after = [f for f in ws_events[0]["sent"][sent_before_revoke:] if "UPDATE_LOCATION" in str(f)]
        assert not loc_frames_after, f"Unexpected UPDATE_LOCATION after revocation: {loc_frames_after}"

        for path in [
            f"/barathons/{barathon_id}",
            f"/barathons/{barathon_id}/active-view",
            f"/barathons/{barathon_id}/my-role",
            f"/barathons/{barathon_id}/roles",
            f"/barathons/{barathon_id}/expenses",
            f"/barathons/{barathon_id}/photo-mystery",
        ]:
            c, body = http_json("GET", f"{BASE_API}{path}", token=guest_token)
            assert c == 403, f"Expected 403 on GET {path}, got {c}: {body}"

        c, _ = http_json(
            "POST",
            f"{BASE_API}/barathons/{barathon_id}/stops/{stop1_id}/timer",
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
        jetable_email = f"jetable_{ts}@example.test"
        jetable_pass = ephemeral_password()
        jetable_id, jetable_token = register_and_login(jetable_email, f"Jetable_{ts}", jetable_pass)

        c, solo_b = http_json(
            "POST",
            f"{BASE_API}/barathons",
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
        assert c == 201
        solo_id = solo_b["id"]

        c, _ = http_json("POST", f"{BASE_API}/forgot-password/request", {"email": jetable_email})
        assert c == 200
        assert psql(f"SELECT count(*) FROM password_reset_tokens WHERE lower(email)=lower('{jetable_email}');") == "1"
        assert int(psql(f"SELECT count(*) FROM app_usage_logs WHERE user_id={jetable_id};")) >= 1
        c, _ = http_json(
            "POST",
            f"{BASE_API}/barathons/{barathon_id}/participants",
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
        del_page.goto(f"{BASE_WEB}/delete-account", wait_until="networkidle")
        del_page.evaluate("() => window.localStorage.setItem('pubrush_token', 'stale-token-to-clear')")
        del_page.get_by_placeholder("votre-email@exemple.com").fill(jetable_email)
        del_page.get_by_placeholder("••••••••••••").fill(jetable_pass)
        del_page.locator("input[type='checkbox']").check()
        del_page.get_by_role("button", name="Supprimer définitivement mon compte maintenant").click()
        del_page.get_by_text("Votre compte a été supprimé avec succès").wait_for(timeout=15000)

        tok_after = del_page.evaluate("() => window.localStorage.getItem('pubrush_token')")
        assert tok_after is None, f"pubrush_token should be deleted on /delete-account, got: {tok_after}"

        orga_ws.wait_for_message(
            lambda m: m.get("type") == "FRIEND_LOCATION_EXPIRED" and m.get("payload", {}).get("user_id") == jetable_id,
            timeout_s=6.0,
        )
        assert jet_me_ws.wait_for_close(timeout_s=6.0) == 1008
        assert jet_bar_ws.wait_for_close(timeout_s=6.0) == 1008
        jet_me_ws.close()
        jet_bar_ws.close()

        assert psql(f"SELECT count(*) FROM users WHERE id={jetable_id};") == "0"
        assert psql(f"SELECT count(*) FROM barathons WHERE id={solo_id};") == "0"
        assert psql(f"SELECT count(*) FROM barathon_stops WHERE barathon_id={solo_id};") == "0"
        assert psql(f"SELECT count(*) FROM barathon_participants WHERE user_id={jetable_id};") == "0"
        assert psql(f"SELECT count(*) FROM app_usage_logs WHERE user_id={jetable_id};") == "0"
        assert psql(f"SELECT count(*) FROM password_reset_tokens WHERE lower(email)=lower('{jetable_email}');") == "0"

        c, _ = http_json("GET", f"{BASE_API}/me", token=jetable_token)
        assert c == 401, f"Expected 401 on /me with deleted user JWT, got {c}"
        c, _ = http_json("POST", f"{BASE_API}/login", {"email": jetable_email, "password": jetable_pass})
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
        timer_page.goto(f"{BASE_WEB}/join/{join_code}", wait_until="domcontentloaded")
        timer_page.get_by_placeholder("Ex : Sophie, Thomas, Alex…").fill("ChronoChrome")
        timer_page.locator("button[type='submit']").click()
        timer_page.get_by_text("Chrono en attente").wait_for(timeout=15000)

        c, _ = http_json(
            "POST",
            f"{BASE_API}/barathons/{barathon_id}/stops/{stop1_id}/timer",
            {"action": "start", "version": 0, "duration_seconds": 60},
            token=orga_token,
        )
        assert c == 204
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

        c, active_state = http_json("GET", f"{BASE_API}/barathons/{barathon_id}", token=orga_token)
        assert c == 200 and active_state["status"] == "started", f"Expected barathon still started at 00:00: {active_state['status']}"

        c, next_res = http_json(
            "POST",
            f"{BASE_API}/barathons/{barathon_id}/next-step?expected_stop_id={stop1_id}",
            token=orga_token,
        )
        assert c == 200, f"next-step after timer expiry failed ({c}): {next_res}"

        timer_page.get_by_text("Le Grand Bar").first.wait_for(timeout=10000)
        timer_page.get_by_text("Chrono en attente").first.wait_for(timeout=10000)
        c, after_state = http_json("GET", f"{BASE_API}/barathons/{barathon_id}", token=orga_token)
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


if __name__ == "__main__":
    sys.exit(main())
