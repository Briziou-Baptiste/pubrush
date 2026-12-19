from unittest.mock import MagicMock, patch
import pytest
from fastapi import HTTPException, Response

from app.api.routes import bars
from app.core.logging_filter import SensitiveDataFilter
from app.schemas import BarSearchResult
from app.models import PlacesProviderDailyBudget
from sqlalchemy import select
from datetime import datetime, timezone


@pytest.fixture(autouse=True)
def reset_places_state(db_session):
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
    bars.CITY_CACHE.set(("Paris",), [bars.CitySearchResult(id="osm:R:1", name="Paris", country="France", latitude=48.8501, longitude=2.3771)])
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

        # The verified public origin hits cache; a viewport never does.
        resp2 = Response()
        res2 = bars.get_nearby_bars(
            lat=48.8501, lon=2.3771, max_travel_time_minutes=10,
            filter_key="bar", coord_source="city", response=resp2,
            db=MagicMock(), current_user=MagicMock(),
        )
        assert len(res2) == 1
        assert mock_overpass.call_count == 1
        bars.get_nearby_bars(lat=48.8501, lon=2.3771, max_travel_time_minutes=10,
                            filter_key="bar", coord_source="viewport", db=MagicMock(),
                            response=Response(), current_user=MagicMock())
        assert mock_overpass.call_count == 2
        assert len(bars.NEARBY_CACHE) == 1


@pytest.mark.parametrize("coord_source", ["gps", "viewport", "unknown", None, "legacy_invalid", "city", "stop"])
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


def test_overpass_fallback_charges_each_actual_external_call(db_session):
    overpass = bars.PROVIDER_BUDGETS["overpass"]
    photon = bars.PROVIDER_BUDGETS["photon"]
    with patch.object(bars, "_http_get_json", side_effect=[TimeoutError(), TimeoutError(), {"features": []}]):
        res = bars.search_overpass_nearby(48.856, 2.352, 800, filter_key="bar")
    assert res.provider == "photon"
    assert res.limited is True
    counts = dict(db_session.execute(select(PlacesProviderDailyBudget.provider, PlacesProviderDailyBudget.reservations)).all())
    assert counts == {"overpass_fr": 1, "overpass_de": 1, "photon": 1}


def test_overpass_exhausted_budget_degrades_gracefully(db_session):
    overpass = bars.PROVIDER_BUDGETS["overpass"]
    photon = bars.PROVIDER_BUDGETS["photon"]
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    db_session.add_all([PlacesProviderDailyBudget(provider=name, utc_day=day, reservations=limit)
                        for name, limit in (*bars.OVERPASS_MIRROR_BUDGETS, ("photon", photon.daily_budget))])
    db_session.commit()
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


def test_cities_proxy_returns_429_when_photon_budget_exhausted(db_session):
    photon = bars.PROVIDER_BUDGETS["photon"]
    db_session.add(PlacesProviderDailyBudget(provider="photon", utc_day=datetime.now(timezone.utc).strftime("%Y-%m-%d"), reservations=photon.daily_budget))
    db_session.commit()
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


def test_budget_exhaustion_survives_new_instance(db_session):
    settings = dict(max_concurrent=1, rate_per_window=10, rate_window_seconds=10,
                    daily_budget=1, timeout_seconds=4, day_fn=lambda: "2026-12-18")
    first = bars.ProviderBudget("photon", **settings)
    assert first.try_acquire() == (True, "ok")
    first.release()
    assert first.try_acquire() == (False, "daily_budget_exhausted")
    recreated = bars.ProviderBudget("photon", **settings)
    assert recreated.try_acquire() == (False, "daily_budget_exhausted")


def test_text_search_does_not_cache_viewport_or_unverified_origin(db_session):
    for source in ("gps", "viewport", "unknown", "city", "stop", None):
        with patch.object(bars, "search_photon", return_value=_sample_bar()) as provider:
            for _ in range(2):
                bars.search_bars(q="synthetic", lat=48.849, lon=2.377, filter_key=None,
                                 coord_source=source, db=db_session, current_user=MagicMock())
            assert provider.call_count == 2
            assert len(bars.SEARCH_CACHE) == 0


def test_persistence_failure_prevents_all_external_calls():
    with patch.object(bars, "reserve_provider_daily_call", side_effect=RuntimeError("synthetic DB failure")), \
         patch.object(bars, "_http_get_json") as http:
        with pytest.raises(HTTPException) as exc:
            bars.search_cities_proxy(q="Paris", current_user=MagicMock())
        assert exc.value.status_code == 429
        with pytest.raises(HTTPException) as exc:
            bars.search_photon("bar", 48.856, 2.352)
        assert exc.value.status_code == 429
        nearby = bars.search_overpass_nearby(48.856, 2.352, 800, filter_key="bar")
        assert nearby.provider == "none" and nearby.limited
        http.assert_not_called()
    # The failure releases the concurrency lease.
    with patch.object(bars, "_http_get_json", return_value={"features": []}) as http:
        bars.search_cities_proxy(q="Paris", current_user=MagicMock())
        http.assert_called_once()


def test_overpass_mirror_budgets_are_independent(db_session):
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    primary, secondary = bars.OVERPASS_MIRROR_BUDGETS
    db_session.add(PlacesProviderDailyBudget(provider=primary[0], utc_day=day, reservations=primary[1]))
    db_session.commit()
    with patch.object(bars, "_http_get_json", return_value={"elements": []}) as http:
        bars.search_overpass_nearby(48.856, 2.352, 800, filter_key="bar")
        http.assert_called_once()
        assert "overpass-api.de" in http.call_args.args[0]
    counts = dict(db_session.execute(select(PlacesProviderDailyBudget.provider, PlacesProviderDailyBudget.reservations)).all())
    assert counts == {primary[0]: primary[1], secondary[0]: 1}


def test_recipe_autocomplete_is_bounded_and_never_uses_google_or_gps_cache(db_session, monkeypatch):
    monkeypatch.setenv("PLACE_SEARCH_PROVIDER", "google")
    sample = _sample_bar()[0]
    options = dict(lat=48.849, lon=2.377, filter_key=None, coord_source="gps",
                   autocomplete=True, db=db_session, current_user=MagicMock())
    with patch.object(bars, "search_photon", return_value=[sample] * 5) as photon, \
         patch.object(bars, "search_google_places") as google:
        assert bars.search_bars(q="ab", **options) == []
        photon.assert_not_called()
        assert len(bars.search_bars(q="abc", **options)) == 3
        photon.assert_called_once_with("abc", 48.849, 2.377, "venue")
        assert len(bars.SEARCH_CACHE) == 0
        google.assert_not_called()
        assert bars.PROVIDER_BUDGETS["photon_autocomplete"].daily_budget == 400
        assert bars.PROVIDER_BUDGETS["photon"].daily_budget == 2000
        for query in ("abcd", "abcde"):
            bars.search_bars(q=query, **options)
        with pytest.raises(HTTPException) as limited:
            bars.search_bars(q="abcdef", **options)
        assert limited.value.status_code == 429
        assert photon.call_count == 3
