import json
import urllib.error
from io import BytesIO
from unittest.mock import MagicMock, patch

import pytest

from app.api.routes import bars
from app.models import User


def _waypoints_toulouse():
    return [
        {"latitude": 43.6045, "longitude": 1.4440},
        {"latitude": 43.6062, "longitude": 1.4465},
        {"latitude": 43.6080, "longitude": 1.4488},
    ]


def _ors_geojson(num_waypoints: int, distances=None, durations=None):
    """Build a valid ORS GeoJSON LineString response for num_waypoints."""
    coords = []
    way_points = []
    for i in range(num_waypoints):
        way_points.append(len(coords))
        coords.append([1.4440 + i * 0.002, 43.6045 + i * 0.002])
        if i < num_waypoints - 1:
            coords.append([1.4450 + i * 0.002, 43.6052 + i * 0.002])
    segments = []
    for i in range(num_waypoints - 1):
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
    monkeypatch.delenv("OPENROUTESERVICE_ENABLED", raising=False)
    yield
    bars.ROUTE_SEGMENT_CACHE.clear()
    bars.PROVIDER_BUDGETS["openrouteservice"].reset()


def test_route_requires_auth(client):
    resp = client.post("/bars/route", json={"waypoints": _waypoints_toulouse()})
    assert resp.status_code == 401


def test_route_fallback_when_ors_not_configured(client, user_auth_headers):
    with patch.object(bars, "_http_get_json") as mock_http:
        resp = client.post("/bars/route", json={"waypoints": _waypoints_toulouse()}, headers=user_auth_headers)
    assert resp.status_code == 200
    mock_http.assert_not_called()
    body = resp.json()
    assert body["provider"] == "haversine"
    assert body["reason"] == "not_configured"
    assert body["attribution"] is None
    assert body["summary"]["mode"] == "estimated"
    assert body["summary"]["straight_line_count"] == 2
    assert body["summary"]["walking_count"] == 0
    assert len(body["segments"]) == 2
    for seg in body["segments"]:
        assert seg["status"] == "straight_line"
        assert seg["provider"] == "haversine"
        assert seg["distance_meters"] > 0
        assert seg["duration_minutes"] >= 1
        assert len(seg["coordinates"]) == 2


def test_route_batches_uncached_segments_and_caches_per_segment(client, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")
    wps = _waypoints_toulouse()

    with (
        patch.object(bars, "reserve_provider_daily_call", return_value=True),
        patch.object(bars, "_http_get_json", return_value=_ors_geojson(3, [310.0, 420.0], [240.0, 300.0])) as mock_http,
    ):
        resp = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
        assert resp.status_code == 200
        # 3 waypoints (2 segments) cost exactly ONE ORS request.
        assert mock_http.call_count == 1
        assert "test-secret-ors-key" not in resp.text

        body = resp.json()
        assert body["provider"] == "openrouteservice"
        assert body["reason"] == "ok"
        assert body["attribution"] == bars.OPENROUTESERVICE_ATTRIBUTION
        assert body["summary"]["mode"] == "walking"
        assert body["summary"]["walking_count"] == 2
        assert body["summary"]["total_distance_meters"] == 730
        assert body["summary"]["total_duration_minutes"] == 9
        assert body["segments"][0]["status"] == "walking"
        assert body["segments"][0]["coordinates"][0]["latitude"] == pytest.approx(43.6045)
        assert body["segments"][0]["coordinates"][0]["longitude"] == pytest.approx(1.4440)

        # Adding a 4th waypoint reuses both cached segments and only requests segment 3->4.
        wps4 = wps + [{"latitude": 43.6100, "longitude": 1.4510}]
        mock_http.return_value = _ors_geojson(2, [280.0], [210.0])
        resp2 = client.post("/bars/route", json={"waypoints": wps4}, headers=user_auth_headers)
        assert resp2.status_code == 200
        assert mock_http.call_count == 2
        payload_sent = json.loads(mock_http.call_args.kwargs["data_encoded"].decode("utf-8"))
        assert len(payload_sent["coordinates"]) == 2
        body2 = resp2.json()
        assert body2["summary"]["walking_count"] == 3
        assert body2["summary"]["total_distance_meters"] == 1010


def test_route_mixed_mode_when_daily_budget_exhausted_with_cached_segment(client, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")
    wps = _waypoints_toulouse()

    # Prime segment 0->1 in cache.
    with (
        patch.object(bars, "reserve_provider_daily_call", return_value=True),
        patch.object(bars, "_http_get_json", return_value=_ors_geojson(2, [310.0], [240.0])),
    ):
        resp1 = client.post("/bars/route", json={"waypoints": wps[:2]}, headers=user_auth_headers)
        assert resp1.status_code == 200
        assert resp1.json()["summary"]["mode"] == "walking"

    # Now exhaust budget for segment 1->2.
    with (
        patch.object(bars, "reserve_provider_daily_call", return_value=False),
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


def test_route_404_returns_unavailable_not_straight_line(client, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")
    err = urllib.error.HTTPError("https://api.openrouteservice.org", 404, "Not Found", {}, BytesIO(b"{}"))
    with (
        patch.object(bars, "reserve_provider_daily_call", return_value=True),
        patch.object(bars, "_http_get_json", side_effect=err),
    ):
        resp = client.post("/bars/route", json={"waypoints": _waypoints_toulouse()[:2]}, headers=user_auth_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["provider"] == "none"
    assert body["reason"] == "route_not_found"
    assert body["summary"]["mode"] == "unavailable"
    assert body["segments"][0]["status"] == "unavailable"


def test_route_malformed_response_falls_back_to_haversine(client, user_auth_headers, monkeypatch):
    monkeypatch.setenv("OPENROUTESERVICE_API_KEY", "test-secret-ors-key")
    with (
        patch.object(bars, "reserve_provider_daily_call", return_value=True),
        patch.object(bars, "_http_get_json", return_value={"features": []}),
    ):
        resp = client.post("/bars/route", json={"waypoints": _waypoints_toulouse()[:2]}, headers=user_auth_headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["provider"] == "haversine"
    assert body["reason"] == "provider_error"
    assert body["summary"]["mode"] == "estimated"


def test_route_rejects_too_many_waypoints(client, user_auth_headers):
    wps = [{"latitude": 43.6 + i * 0.001, "longitude": 1.44 + i * 0.001} for i in range(bars.MAX_ROUTE_WAYPOINTS + 1)]
    resp = client.post("/bars/route", json={"waypoints": wps}, headers=user_auth_headers)
    assert resp.status_code == 422


def test_purge_all_places_caches_clears_route_segment_cache():
    bars.ROUTE_SEGMENT_CACHE.set(("k",), "v")
    with patch.object(bars.ROUTE_SEGMENT_CACHE, "purge_expired", return_value=1) as mock_purge:
        removed = bars.purge_all_places_caches()
    assert removed >= 1
    mock_purge.assert_called_once()
