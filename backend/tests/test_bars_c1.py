from unittest.mock import MagicMock, patch
import time
import pytest
from fastapi import HTTPException, Response

from app.api.routes import bars
from app.core.logging_filter import SensitiveDataFilter
from app.schemas import BarSearchResult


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


def test_nearby_cache_works_without_walking_routing():
    bars.NEARBY_CACHE.clear()
    bars._PLACES_CALL_TIMESTAMPS.clear()
    sample = bars.NearbyResults(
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

    with (
        patch.object(bars, "_walking_routing_enabled", return_value=False),
        patch.object(bars, "search_overpass_nearby", return_value=sample) as mock_overpass,
    ):
        resp1 = Response()
        res1 = bars.get_nearby_bars(
            lat=48.8501,
            lon=2.3771,
            max_travel_time_minutes=10,
            filter_key="bar",
            response=resp1,
            db=MagicMock(),
            current_user=MagicMock(),
        )
        assert len(res1) == 1
        assert mock_overpass.call_count == 1

        # Slightly different coords rounding to same 3-decimal bucket hit cache
        resp2 = Response()
        res2 = bars.get_nearby_bars(
            lat=48.8502,
            lon=2.3772,
            max_travel_time_minutes=10,
            filter_key="bar",
            response=resp2,
            db=MagicMock(),
            current_user=MagicMock(),
        )
        assert len(res2) == 1
        assert mock_overpass.call_count == 1


def test_places_global_rate_limit_blocks_excess_calls():
    bars._PLACES_CALL_TIMESTAMPS.clear()
    now = time.monotonic()
    bars._PLACES_CALL_TIMESTAMPS.extend([now] * bars._PLACES_MAX_CALLS_PER_WINDOW)
    try:
        assert bars._acquire_external_places_slot() is False
        resp = Response()
        res = bars.get_nearby_bars(
            lat=48.856,
            lon=2.352,
            max_travel_time_minutes=10,
            filter_key=None,
            response=resp,
            db=MagicMock(),
            current_user=MagicMock(),
        )
        assert list(res) == []
        assert resp.headers.get("X-Places-Reason") == "rate_limited"
    finally:
        bars._PLACES_CALL_TIMESTAMPS.clear()


def test_sensitive_data_filter_redacts_coordinates():
    line = 'GET /bars/nearby?lat=48.85661&lon=2.35222&max_travel_time_minutes=10 HTTP/1.1'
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
