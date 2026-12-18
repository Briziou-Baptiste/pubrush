from unittest.mock import MagicMock, patch
import pytest
from fastapi import HTTPException, Response

from app.api.routes import bars
from app.core.logging_filter import SensitiveDataFilter
from app.schemas import BarSearchResult


@pytest.fixture(autouse=True)
def reset_places_state():
    bars.NEARBY_CACHE.clear()
    bars.SEARCH_CACHE.clear()
    bars.CITY_CACHE.clear()
    bars._reset_all_provider_budgets()
    yield
    bars.NEARBY_CACHE.clear()
    bars.SEARCH_CACHE.clear()
    bars.CITY_CACHE.clear()
    bars._reset_all_provider_budgets()


def _sample_bar():
    return bars.NearbyResults(
        [
            BarSearchResult(
                name="Le Baron Rouge",
                street="1 Rue Théophile Roussel",
                city="Paris",
                country="France",
                latitude=48.8492,
                longitude=2.3774,
                stop_type="bar",
            )
        ],
        provider="overpass",
        raw_count=1,
        limited=False,
        reason="complete",
    )


def test_validate_coords_rejects_partial_or_out_of_range():
    with pytest.raises(HTTPException) as exc:
        bars._validate_coords(48.85, None)
    assert exc.value.status_code == 422

    with pytest.raises(HTTPException) as exc:
        bars._validate_coords(95.0, 2.35)
    assert exc.value.status_code == 422

    with pytest.raises(HTTPException) as exc:
        bars._validate_coords(48.85, float("nan"))
    assert exc.value.status_code == 422

    assert bars._validate_coords(None, None) == (None, None)
    assert bars._validate_coords(48.856, 2.352) == (48.856, 2.352)


def test_nearby_cache_works_without_walking_routing_for_safe_provenance():
    sample = _sample_bar()
    with (
        patch.object(bars, "_walking_routing_enabled", return_value=False),
        patch.object(bars, "search_overpass_nearby", return_value=sample) as mock_overpass,
    ):
        resp1 = Response()
        res1 = bars.get_nearby_bars(
            lat=48.8501, lon=2.3771, max_travel_time_minutes=10,
            filter_key="bar", coord_source="city", response=resp1,
            db=MagicMock(), current_user=MagicMock(),
        )
        assert len(res1) == 1
        assert mock_overpass.call_count == 1
        assert len(bars.NEARBY_CACHE) == 1

        # Same 3-decimal bucket with safe provenance hits cache
        resp2 = Response()
        res2 = bars.get_nearby_bars(
            lat=48.8502, lon=2.3772, max_travel_time_minutes=10,
            filter_key="bar", coord_source="viewport", response=resp2,
            db=MagicMock(), current_user=MagicMock(),
        )
        assert len(res2) == 1
        assert mock_overpass.call_count == 1


@pytest.mark.parametrize("coord_source", ["gps", "unknown", None, "legacy_invalid"])
def test_gps_and_unknown_provenance_are_never_cached(coord_source):
    sample = _sample_bar()
    with (
        patch.object(bars, "_walking_routing_enabled", return_value=False),
        patch.object(bars, "search_overpass_nearby", return_value=sample) as mock_overpass,
    ):
        for _ in range(2):
            res = bars.get_nearby_bars(
                lat=48.849, lon=2.377, max_travel_time_minutes=10,
                filter_key="bar", coord_source=coord_source, response=Response(),
                db=MagicMock(), current_user=MagicMock(),
            )
            assert len(res) == 1
        assert len(bars.NEARBY_CACHE) == 0
        assert mock_overpass.call_count == 2


def test_expiring_cache_purges_without_reads_or_saturation():
    now = [1000.0]
    cache = bars.ExpiringCache(max_size=10, ttl_seconds=60, time_fn=lambda: now[0])
    cache.set(("a",), "value-a")
    cache.set(("b",), "value-b")
    assert len(cache._cache) == 2

    now[0] = 1061.0
    # Proactive sweep removes expired items without ever reading them via get().
    evicted = cache.purge_expired()
    assert evicted == 2
    assert len(cache._cache) == 0


def test_provider_budget_daily_limit_and_rollover():
    now = [100.0]
    day = ["2026-12-18"]
    budget = bars.ProviderBudget(
        "photon",
        max_concurrent=2,
        rate_per_window=10,
        rate_window_seconds=10.0,
        daily_budget=2,
        timeout_seconds=4.0,
        max_attempts=1,
        mono_fn=lambda: now[0],
        day_fn=lambda: day[0],
    )
    ok1, _ = budget.try_acquire()
    budget.release()
    ok2, _ = budget.try_acquire()
    budget.release()
    ok3, reason3 = budget.try_acquire()
    assert (ok1, ok2, ok3) == (True, True, False)
    assert reason3 == "daily_budget_exhausted"

    # Next UTC day automatically resets daily budget
    day[0] = "2026-12-19"
    ok4, _ = budget.try_acquire()
    budget.release()
    assert ok4 is True


def test_overpass_fallback_charges_each_actual_external_call():
    overpass = bars.PROVIDER_BUDGETS["overpass"]
    photon = bars.PROVIDER_BUDGETS["photon"]
    with patch.object(bars, "_http_get_json", side_effect=[TimeoutError(), TimeoutError(), {"features": []}]):
        res = bars.search_overpass_nearby(48.856, 2.352, 800, filter_key="bar")
    assert res.provider == "photon"
    assert res.limited is True
    assert overpass._day_count == 2  # 1 primary + 1 backup
    assert photon._day_count == 1    # 1 fallback call


def test_overpass_exhausted_budget_degrades_gracefully():
    overpass = bars.PROVIDER_BUDGETS["overpass"]
    photon = bars.PROVIDER_BUDGETS["photon"]
    overpass._day_count = overpass.daily_budget
    photon._day_count = photon.daily_budget
    with patch.object(bars, "_http_get_json") as mock_http:
        res = bars.search_overpass_nearby(48.856, 2.352, 800, filter_key="bar")
    assert mock_http.call_count == 0
    assert list(res) == []
    assert res.provider == "none"
    assert res.limited is True
    assert res.reason == "provider_rate_limited"


def test_cities_proxy_preserves_distinct_osm_ids_and_caches():
    photon_payload = {
        "features": [
            {
                "geometry": {"coordinates": [2.3574, 48.9362]},
                "properties": {"osm_id": 7444, "osm_type": "R", "name": "Saint-Denis", "county": "Seine-Saint-Denis", "state": "Île-de-France", "country": "France"},
            },
            {
                "geometry": {"coordinates": [2.358, 48.937]},
                "properties": {"osm_id": 9999, "osm_type": "N", "name": "Saint-Denis", "county": "Seine-Saint-Denis", "state": "Île-de-France", "country": "France"},
            },
        ]
    }
    with patch.object(bars, "_http_get_json", return_value=photon_payload) as mock_http:
        res1 = bars.search_cities_proxy(q="Saint-Denis", current_user=MagicMock())
        res2 = bars.search_cities_proxy(q="Saint-Denis", current_user=MagicMock())
    assert mock_http.call_count == 1  # served from CITY_CACHE
    assert len(res1) == 2
    assert {c.id for c in res1} == {"osm:R:7444", "osm:N:9999"}
    assert len(res2) == 2


def test_cities_proxy_returns_429_when_photon_budget_exhausted():
    photon = bars.PROVIDER_BUDGETS["photon"]
    photon._day_count = photon.daily_budget
    with pytest.raises(HTTPException) as exc:
        bars.search_cities_proxy(q="Paris", current_user=MagicMock())
    assert exc.value.status_code == 429


def test_sensitive_data_filter_redacts_coordinates():
    line = "GET /bars/nearby?lat=48.85661&lon=2.35222&max_travel_time_minutes=10 HTTP/1.1"
    redacted = SensitiveDataFilter.redact(line)
    assert "48.85661" not in redacted
    assert "2.35222" not in redacted
    assert "lat=[REDACTED]" in redacted
    assert "lon=[REDACTED]" in redacted

    js = '{"latitude": 48.8566, "longitude": 2.3522, "name": "ok"}'
    redacted_js = SensitiveDataFilter.redact(js)
    assert "48.8566" not in redacted_js
    assert "2.3522" not in redacted_js
    assert '"name": "ok"' in redacted_js
