import json
import secrets
import urllib.error
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import pytest
from sqlalchemy import select, text

from app.api.routes import bars
from app.models import Barathon, BarathonStop, WebSession, PlacesProviderRollingBudget, PlacesPublicVenue
from app.schemas import BarSearchResult
from app.services import web_auth


REPO_ROOT = Path(__file__).resolve().parents[2]


def _waypoints_toulouse():
    return [
        {"latitude": 43.6045, "longitude": 1.4440},
        {"latitude": 43.6062, "longitude": 1.4465},
        {"latitude": 43.6080, "longitude": 1.4488},
    ]


def _register_waypoints(wps):
    venues = []
    for i, wp in enumerate(wps):
        venue = BarSearchResult(name=f"Venue {i}", latitude=wp["latitude"], longitude=wp["longitude"], stop_type="bar")
        bars._set_osm_public_source(venue, "N", i + 1, "amenity", "bar")
        venues.append(venue)
    bars._register_public_venues(venues)


def _ors_geojson(waypoints, distances=None, durations=None):
    """Build a spatially coherent ORS GeoJSON LineString response matching waypoints."""
    coords = []
    way_points = []
    for i, wp in enumerate(waypoints):
        way_points.append(len(coords))
        coords.append([wp["longitude"], wp["latitude"]])
        if i < len(waypoints) - 1:
            nxt = waypoints[i + 1]
            coords.append([(wp["longitude"] + nxt["longitude"]) / 2.0, (wp["latitude"] + nxt["latitude"]) / 2.0])
    segments = []
    for i in range(len(waypoints) - 1):
        segments.append({
            "distance": (distances[i] if distances else 320.4),
            "duration": (durations[i] if durations else 245.0),
        })
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": coords},
                "properties": {
                    "segments": segments,
                    "way_points": way_points,
                },
            }
        ],
    }


@pytest.fixture(autouse=True)
def reset_route_state(monkeypatch):
    bars.ROUTE_SEGMENT_CACHE.clear()
    bars.PROVIDER_BUDGETS["openrouteservice"].reset()
    monkeypatch.delenv("OPENROUTESERVICE_API_KEY", raising=False)
    monkeypatch.setenv("OPENROUTESERVICE_ENABLED", "true")
    monkeypatch.delenv("OPENROUTESERVICE_DIRECTIONS_URL", raising=False)
    yield
    bars.ROUTE_SEGMENT_CACHE.clear()
    bars.PROVIDER_BUDGETS["openrouteservice"].reset()


def test_official_ors_url_and_50_waypoint_limit():
    assert bars.OPENROUTESERVICE_DEFAULT_URL == "https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson"
    assert bars.MAX_ROUTE_WAYPOINTS == 50


def test_route_requires_auth(client):
    resp = client.post("/bars/route", json={"waypoints": _waypoints_toulouse()})
    assert resp.status_code == 401


def test_route_web_session_requires_csrf_and_origin(client, db_session, test_user, monkeypatch):
    secret = secrets.token_urlsafe(32)
    session = WebSession(
        user_id=test_user.id,
        digest=web_auth.digest(secret),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
    )
    db_session.add(session)
    db_session.commit()

    origin = getattr(client.app.state, "web_origin", "http://testserver")
    client.app.state.web_origin = origin
    client.cookies.set(web_auth.COOKIE_NAME, secret)

    # Missing CSRF token -> 403
    no_csrf = client.post("/bars/route", json={"waypoints": _waypoints_toulouse()}, headers={"Origin": origin})
    assert no_csrf.status_code == 403

    # Invalid CSRF token -> 403
    bad_csrf = client.post(
        "/bars/route",
        json={"waypoints": _waypoints_toulouse()},
        headers={"Origin": origin, web_auth.CSRF_HEADER: "invalid"},
    )
    assert bad_csrf.status_code == 403

    # Valid Origin + CSRF token -> 200 (safe Haversine fallback since ORS is unconfigured)
    ok = client.post(
        "/bars/route",
        json={"waypoints": _waypoints_toulouse()},
        headers={"Origin": origin, web_auth.CSRF_HEADER: web_auth.csrf_token(secret)},
    )
    assert ok.status_code == 200
    assert ok.json()["provider"] == "haversine"
    client.cookies.clear()


def test_p0_unverified_or_private_coordinates_never_reach_ors_or_cache(client, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")
    wps = _waypoints_toulouse()

    # Client tries to smuggle arbitrary coordinates + fake provenance claims
    body_in = {
        "waypoints": [
            {**wps[0], "coord_source": "city", "is_public": True, "verified": True},
            {**wps[1], "coord_source": "city", "is_public": True, "verified": True},
        ]
    }
    with (
        patch.object(bars, "reserve_ors_call", return_value=(True, "ok")),
        patch.object(bars, "_http_get_json") as mock_http,
    ):
        resp = client.post("/bars/route", json=body_in, headers=user_auth_headers)
    assert resp.status_code == 200
    mock_http.assert_not_called()
    assert len(bars.ROUTE_SEGMENT_CACHE) == 0
    body = resp.json()
    assert body["provider"] == "haversine"
    assert body["reason"] == "unverified_waypoints"
    assert body["summary"]["mode"] == "estimated"


def test_p0_server_resolved_barathon_enforces_membership_and_stop_type(client, db_session, test_user, user_auth_headers, user_2_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")
    wps = _waypoints_toulouse()
    # Register only the first two bar stops as public venues; third is a private meeting_point.
    _register_waypoints(wps[:2])

    b = Barathon(
        name="Capitole Crawl",
        created_by_user_id=test_user.id,
        status="planned",
        join_code="CAPIT1",
        start_datetime=datetime.now(timezone.utc) + timedelta(days=1),
        max_time_in_bar_minutes=30,
        travel_time_between_bars_minutes=10,
    )
    db_session.add(b)
    db_session.flush()
    s1 = BarathonStop(barathon_id=b.id, name="Bar 1", stop_type="bar", latitude=wps[0]["latitude"], longitude=wps[0]["longitude"], stop_order=1)
    s2 = BarathonStop(barathon_id=b.id, name="Bar 2", stop_type="bar", latitude=wps[1]["latitude"], longitude=wps[1]["longitude"], stop_order=2)
    s3 = BarathonStop(barathon_id=b.id, name="Home", stop_type="meeting_point", latitude=wps[2]["latitude"], longitude=wps[2]["longitude"], stop_order=3)
    db_session.add_all([s1, s2, s3])
    db_session.commit()

    # Non-member is rejected with 403
    denied = client.post("/bars/route", json={"barathon_id": b.id}, headers=user_2_auth_headers)
    assert denied.status_code == 403

    # Creator gets real ORS ONLY for verified bar->bar segment; meeting_point gets local Haversine
    with (
        patch.object(bars, "reserve_ors_call", return_value=(True, "ok")),
        patch.object(bars, "_http_get_json", return_value=_ors_geojson(wps[:2], [310.0], [240.0])) as mock_http,
    ):
        resp = client.post(
            "/bars/route",
            json={"barathon_id": b.id, "stop_ids": [s1.id, s2.id, s3.id]},
            headers=user_auth_headers,
        )
    assert resp.status_code == 200
    assert mock_http.call_count == 1
    sent_payload = json.loads(mock_http.call_args.kwargs["data_encoded"].decode("utf-8"))
    assert len(sent_payload["coordinates"]) == 2
    body = resp.json()
    assert body["summary"]["walking_count"] == 1
    assert body["summary"]["straight_line_count"] == 1
    assert body["summary"]["mode"] == "mixed"
    assert body["reason"] == "partial_unverified"


def test_route_disabled_never_serves_stale_ors_cache(client, user_auth_headers, monkeypatch):
    wps = _waypoints_toulouse()[:2]
    _register_waypoints(wps)
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")
    monkeypatch.setenv("OPENROUTESERVICE_ENABLED", "true")

    # Prime cache while enabled
    with (
        patch.object(bars, "reserve_ors_call", return_value=(True, "ok")),
        patch.object(bars, "_http_get_json", return_value=_ors_geojson(wps, [310.0], [240.0])),
    ):
        r1 = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
    assert r1.status_code == 200
    assert r1.json()["summary"]["mode"] == "walking"
    assert len(bars.ROUTE_SEGMENT_CACHE) == 1

    # Disable ORS -> must NOT serve cached ORS walking segment
    monkeypatch.setenv("OPENROUTESERVICE_ENABLED", "false")
    with patch.object(bars, "_http_get_json") as mock_http:
        r2 = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
    assert r2.status_code == 200
    mock_http.assert_not_called()
    assert r2.json()["provider"] == "haversine"
    assert r2.json()["reason"] == "disabled"
    assert r2.json()["summary"]["walking_count"] == 0


def test_route_supports_50_waypoints_and_rejects_51(client, user_auth_headers, monkeypatch):
    wps50 = [{"latitude": 43.6000 + i * 0.0005, "longitude": 1.4400 + i * 0.0005} for i in range(50)]
    _register_waypoints(wps50)
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")

    with (
        patch.object(bars, "reserve_ors_call", return_value=(True, "ok")),
        patch.object(bars, "_http_get_json", return_value=_ors_geojson(wps50)) as mock_http,
    ):
        ok = client.post("/bars/route", json={"waypoints": wps50}, headers=user_auth_headers)
    assert ok.status_code == 200
    assert mock_http.call_count == 1
    assert ok.json()["summary"]["walking_count"] == 49
    assert ok.json()["summary"]["mode"] == "walking"

    wps51 = wps50 + [{"latitude": 43.6300, "longitude": 1.4700}]
    too_many = client.post("/bars/route", json={"waypoints": wps51}, headers=user_auth_headers)
    assert too_many.status_code == 422


def test_route_rejects_incoherent_geometry_and_does_not_cache(client, user_auth_headers, monkeypatch):
    wps = _waypoints_toulouse()[:2]
    _register_waypoints(wps)
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")

    # Snapped endpoints 100s of km away (Paris instead of Toulouse)
    shifted = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {"type": "LineString", "coordinates": [[2.3522, 48.8566], [2.3600, 48.8600]]},
            "properties": {"segments": [{"distance": 300.0, "duration": 220.0}], "way_points": [0, 1]},
        }],
    }
    # Reversed endpoints
    reversed_geom = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {"type": "LineString", "coordinates": [[wps[1]["longitude"], wps[1]["latitude"]], [wps[0]["longitude"], wps[0]["latitude"]]]},
            "properties": {"segments": [{"distance": 300.0, "duration": 220.0}], "way_points": [0, 1]},
        }],
    }
    # Impossibly short distance vs Haversine (> 50 m apart)
    tiny_dist = _ors_geojson(wps, distances=[10.0], durations=[200.0])

    for bad_payload in (shifted, reversed_geom, tiny_dist):
        bars.ROUTE_SEGMENT_CACHE.clear()
        with (
            patch.object(bars, "reserve_ors_call", return_value=(True, "ok")),
            patch.object(bars, "_http_get_json", return_value=bad_payload),
        ):
            resp = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
        assert resp.status_code == 200
        assert resp.json()["provider"] == "haversine"
        assert resp.json()["reason"] == "provider_error"
        assert len(bars.ROUTE_SEGMENT_CACHE) == 0


def test_grouped_chain_binary_split_recovers_routable_segments(client, user_auth_headers, monkeypatch):
    wps = _waypoints_toulouse() + [{"latitude": 43.6095, "longitude": 1.4510}]
    _register_waypoints(wps)
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")

    err_404 = urllib.error.HTTPError(bars.OPENROUTESERVICE_DEFAULT_URL, 404, "Not Found", {}, BytesIO(b"{}"))

    def fake_ors(url, data_encoded=None, headers=None, timeout=6):
        coords = json.loads(data_encoded.decode("utf-8"))["coordinates"]
        # Fail any chain that crosses segment index 1 (wps[1] -> wps[2])
        has_bad_edge = any(
            abs(coords[i][1] - wps[1]["latitude"]) < 1e-6 and abs(coords[i + 1][1] - wps[2]["latitude"]) < 1e-6
            for i in range(len(coords) - 1)
        )
        if has_bad_edge:
            raise err_404
        sub_wps = [{"latitude": c[1], "longitude": c[0]} for c in coords]
        return _ors_geojson(sub_wps)

    with (
        patch.object(bars, "reserve_ors_call", return_value=(True, "ok")),
        patch.object(bars, "_http_get_json", side_effect=fake_ors) as mock_http,
    ):
        resp = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)

    assert resp.status_code == 200
    # 1 initial chain + bounded recovery calls (<= MAX_CHAIN_RECOVERY_CALLS)
    assert mock_http.call_count <= 1 + bars.MAX_CHAIN_RECOVERY_CALLS
    body = resp.json()
    assert body["segments"][0]["status"] == "walking"
    assert body["segments"][1]["status"] == "unavailable"
    assert body["segments"][2]["status"] == "walking"
    assert body["summary"]["is_partial"] is True
    assert body["summary"]["mode"] == "mixed"


def test_budget_counter_preserved_on_fallback(client, db_session, user_auth_headers, monkeypatch):
    wps = _waypoints_toulouse()[:2]
    _register_waypoints(wps)
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")

    with patch.object(bars, "_http_get_json", return_value={"features": []}):
        resp = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
    assert resp.status_code == 200
    assert resp.json()["provider"] == "haversine"

    reservations = db_session.scalar(select(PlacesProviderRollingBudget.reservations))
    assert len(reservations) == 1


def test_route_mixed_mode_when_daily_budget_exhausted_with_cached_segment(client, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")
    wps = _waypoints_toulouse()
    _register_waypoints(wps)

    with (
        patch.object(bars, "reserve_ors_call", return_value=(True, "ok")),
        patch.object(bars, "_http_get_json", return_value=_ors_geojson(wps[:2], [310.0], [240.0])),
    ):
        resp1 = client.post("/bars/route", json={"waypoints": wps[:2]}, headers=user_auth_headers)
        assert resp1.status_code == 200
        assert resp1.json()["summary"]["mode"] == "walking"

    with (
        patch.object(bars, "reserve_ors_call", return_value=(False, "daily_budget_exhausted")),
        patch.object(bars, "_http_get_json") as mock_http,
    ):
        resp2 = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
        assert resp2.status_code == 200
        mock_http.assert_not_called()

    body = resp2.json()
    assert body["provider"] == "mixed"
    assert body["reason"] == "daily_budget_exhausted"
    assert body["summary"]["mode"] == "mixed"
    assert body["summary"]["walking_count"] == 1
    assert body["summary"]["straight_line_count"] == 1
    assert body["attribution"] == bars.OPENROUTESERVICE_ATTRIBUTION


def test_purge_all_places_caches_clears_route_only():
    with patch.object(bars.ROUTE_SEGMENT_CACHE, "purge_expired", return_value=1) as mock_route:
        assert bars.purge_all_places_caches() >= 1
    mock_route.assert_called_once()


def test_k8s_ors_config_invariants():
    config_yaml = (REPO_ROOT / "pubrush-k8s" / "pubrush-config.yaml").read_text(encoding="utf-8")
    secrets_tmpl = (REPO_ROOT / "pubrush-k8s" / "pubrush-secrets.template.yaml").read_text(encoding="utf-8")
    deploy_yaml = (REPO_ROOT / "pubrush-k8s" / "backend-deployment.yaml").read_text(encoding="utf-8")

    # Disabled by default in ConfigMap
    assert 'OPENROUTESERVICE_ENABLED: "false"' in config_yaml
    # Placeholder only in template (no real secret)
    assert 'OPENROUTESERVICE_API_KEY: "CHANGE_ME_OPTIONAL_ORS_API_KEY"' in secrets_tmpl
    # Optional configMapKeyRef & secretKeyRef injected via &backend-env
    assert "name: OPENROUTESERVICE_ENABLED" in deploy_yaml
    assert "name: OPENROUTESERVICE_API_KEY" in deploy_yaml
    assert "secretKeyRef:" in deploy_yaml
    assert "optional: true" in deploy_yaml



def _photon_fixture(wps, category="bar", key="amenity"):
    return {"features": [
        {"geometry": {"coordinates": [point["longitude"], point["latitude"]]},
         "properties": {"name": f"Synthetic {i}", "osm_type": "N", "osm_id": i + 1,
                        "osm_key": key, "osm_value": category}}
        for i, point in enumerate(wps)
    ]}


def test_residential_photon_without_filter_never_establishes_public_provenance(client, db_session, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-key")
    monkeypatch.setenv("PLACE_SEARCH_PROVIDER", "photon")
    wps = _waypoints_toulouse()[:2]
    with patch.object(bars, "_http_get_json", return_value=_photon_fixture(wps, "house", "building")):
        found = client.get("/bars/search", params={"q": "Synthetic residence"}, headers=user_auth_headers)
    assert found.status_code == 200 and len(found.json()) == 2
    assert db_session.scalars(select(PlacesPublicVenue)).all() == []
    # Even a preexisting cache entry cannot bypass the durable provenance gate.
    route_key = bars._route_segment_cache_key(*(bars.RouteCoord(**point) for point in wps))
    bars.ROUTE_SEGMENT_CACHE.set(route_key, "poisoned")
    with patch.object(bars, "_http_get_json") as http, patch.object(bars.ROUTE_SEGMENT_CACHE, "get", wraps=bars.ROUTE_SEGMENT_CACHE.get) as read:
        response = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
    assert response.json()["reason"] == "unverified_waypoints"
    http.assert_not_called()
    read.assert_not_called()


def test_historical_barathon_requires_public_revalidation_and_survives_cache_expiry(client, db_session, test_user, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-key")
    monkeypatch.setenv("PLACE_SEARCH_PROVIDER", "photon")
    wps = _waypoints_toulouse()[:2]
    barathon = Barathon(name="Historical", created_by_user_id=test_user.id, status="planned", join_code="HIST01",
                        start_datetime=datetime.now(timezone.utc), max_time_in_bar_minutes=30, travel_time_between_bars_minutes=10)
    db_session.add(barathon)
    db_session.flush()
    db_session.add_all([BarathonStop(barathon_id=barathon.id, name=f"Venue {i}", stop_type="bar", stop_order=i+1, **point) for i,point in enumerate(wps)])
    db_session.commit()
    payload = {"barathon_id": barathon.id}
    # Historical coordinates cannot create their own proof or trigger an external lookup.
    with patch.object(bars, "_http_get_json") as http:
        response = client.post("/bars/route", json=payload, headers=user_auth_headers)
    assert response.json()["reason"] == "unverified_waypoints"
    http.assert_not_called()
    # Explicit, bounded venue search obtains identity and category from public OSM metadata.
    with patch.object(bars, "_http_get_json", return_value=_photon_fixture(wps)) as http:
        response = client.get("/bars/search", params={"q": "Synthetic venue", "filter_key": "bar"}, headers=user_auth_headers)
    assert response.status_code == 200 and http.call_count == 1
    proofs = db_session.scalars(select(PlacesPublicVenue)).all()
    assert {proof.source_id for proof in proofs} == {"osm:node:1", "osm:node:2"}
    assert {proof.category for proof in proofs} == {"bar"}
    # Simulate cache expiry and empty route cache after a process restart.
    bars.purge_all_places_caches(now=bars.time.time()+7201)
    with patch.object(bars, "ROUTE_SEGMENT_CACHE", bars.ExpiringCache()), patch.object(bars, "_http_get_json", return_value=_ors_geojson(wps)) as http:
        response = client.post("/bars/route", json=payload, headers=user_auth_headers)
    assert response.json()["provider"] == "openrouteservice" and http.call_count == 1
    # A same-ID stop edit cannot reuse a stale expected-coordinate request.
    stop = db_session.scalar(select(BarathonStop).where(BarathonStop.barathon_id == barathon.id).order_by(BarathonStop.stop_order))
    stop.latitude = 43.62
    db_session.commit()
    stale = client.post("/bars/route", json={**payload, "waypoints": wps}, headers=user_auth_headers)
    assert stale.status_code == 409


@pytest.mark.parametrize("code", [403, 429])
def test_ors_throttling_stops_chain_recovery_and_next_request(client, user_auth_headers, monkeypatch, code):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-key")
    wps = _waypoints_toulouse()
    _register_waypoints(wps)
    failure = urllib.error.HTTPError(bars.OPENROUTESERVICE_DEFAULT_URL, code, "Throttled", {}, BytesIO(b"{}"))
    with patch.object(bars, "_http_get_json", side_effect=failure) as http:
        for _ in range(2):
            response = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
            assert response.json()["reason"] == "provider_rate_limited"
        assert http.call_count == 1


def test_ors_default_disabled_even_with_key(client, user_auth_headers, monkeypatch):
    monkeypatch.delenv("OPENROUTESERVICE_ENABLED", raising=False)
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-key")
    with patch.object(bars, "_http_get_json") as http:
        response = client.post("/bars/route", json={"waypoints": _waypoints_toulouse()}, headers=user_auth_headers)
    assert response.json()["reason"] == "disabled"
    http.assert_not_called()


def test_source_reclassification_revokes_proof_before_cache_access(client, db_session, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-key")
    monkeypatch.setenv("PLACE_SEARCH_PROVIDER", "photon")
    wps = _waypoints_toulouse()[:2]
    _register_waypoints(wps)
    with patch.object(bars, "_http_get_json", return_value=_ors_geojson(wps)):
        assert client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers).json()["provider"] == "openrouteservice"
    with patch.object(bars, "_http_get_json", return_value=_photon_fixture(wps, "house", "building")):
        assert client.get("/bars/search", params={"q": "Reclassified residence"}, headers=user_auth_headers).status_code == 200
    assert db_session.scalars(select(PlacesPublicVenue)).all() == []
    with patch.object(bars, "_http_get_json") as http, patch.object(bars.ROUTE_SEGMENT_CACHE, "get") as read:
        response = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
    assert response.json()["reason"] == "unverified_waypoints"
    http.assert_not_called()
    read.assert_not_called()


def test_meeting_point_even_at_public_coordinates_is_not_routed(client, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-key")
    wps = _waypoints_toulouse()[:2]
    _register_waypoints(wps)
    with patch.object(bars, "_http_get_json") as http, patch.object(bars.ROUTE_SEGMENT_CACHE, "get") as read:
        response = client.post("/bars/route", json={"waypoints": [{**wps[0], "stop_type": "meeting_point"}, wps[1]]}, headers=user_auth_headers)
    assert response.json()["reason"] == "unverified_waypoints"
    http.assert_not_called()
    read.assert_not_called()


def test_ors_instructions_required_for_segment_metrics(client, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-key")
    wps = _waypoints_toulouse()
    _register_waypoints(wps)
    complete = _ors_geojson(wps)
    for segment in complete["features"][0]["properties"]["segments"]:
        segment["steps"] = [{"instruction": "Navigation text must not be forwarded"}]
    missing = _ors_geojson(wps)
    props = missing["features"][0]["properties"]
    del props["segments"]
    props["summary"] = {"distance": 640.8, "duration": 490}
    props["warnings"] = []

    def provider(url, data_encoded=None, headers=None, timeout=6):
        assert url == bars.OPENROUTESERVICE_DEFAULT_URL
        return complete if json.loads(data_encoded)["instructions"] is True else missing

    with patch.object(bars, "_http_get_json", side_effect=provider) as http:
        response = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
    assert response.status_code == 200
    assert response.json()["summary"]["walking_count"] == 2
    assert http.call_count == 1
    assert "Navigation text" not in response.text
    bars.ROUTE_SEGMENT_CACHE.clear()
    with patch.object(bars, "_http_get_json", return_value=missing):
        response = client.post("/bars/route", json={"waypoints": wps[:2]}, headers=user_auth_headers)
    assert response.json()["provider"] == "haversine"
    assert len(bars.ROUTE_SEGMENT_CACHE) == 0
