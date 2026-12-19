import os
import json
import urllib.request
import urllib.parse
import urllib.error
import ssl
import math
import re
import unicodedata
import logging
from threading import BoundedSemaphore, Lock
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from typing import Optional
from sqlalchemy import delete, select, text, tuple_, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app import db as database
from app.db import get_db
from app.api.deps.auth import get_current_user
from app.models import (User, MapFilter, Barathon, BarathonStop, BarathonParticipant,
                        PlacesPublicVenue, PlacesProviderRollingBudget)
import time
from app.schemas import BarSearchResult


# A list preserves the existing JSON contract; metadata travels in response headers.
class NearbyResults(list):
    def __init__(self, items=(), *, provider="overpass", raw_count=0, limited=False, reason="complete", filtered_count=None):
        super().__init__(items)
        self.provider = provider
        self.raw_count = raw_count
        self.limited = limited
        self.reason = reason
        self.filtered_count = len(self) if filtered_count is None else filtered_count


def _nearby_response(results, response=None, *, cached=False):
    provider = getattr(results, "provider", "unknown")
    raw = getattr(results, "raw_count", len(results))
    filtered = getattr(results, "filtered_count", len(results))
    limited = getattr(results, "limited", False)
    reason = getattr(results, "reason", "unknown")
    if response is not None:
        response.headers.update({
            "X-Places-Provider": provider,
            "X-Places-Raw-Count": str(raw),
            "X-Places-Filtered-Count": str(filtered),
            "X-Places-Returned-Count": str(len(results)),
            "X-Places-Limited": "true" if limited else "false",
            "X-Places-Reason": reason,
        })
    # Enumerated reasons and counts only: never URLs, positions, names or exception text.
    logging.getLogger("uvicorn.error").info(
        "places.nearby provider=%s raw=%d filtered=%d returned=%d limited=%s reason=%s cached=%s",
        provider, raw, filtered, len(results), limited, reason, cached,
    )
    return results


class CitySearchResult(BaseModel):
    id: str
    name: str
    county: Optional[str] = None
    region: Optional[str] = None
    country: str
    latitude: float
    longitude: float


class ExpiringCache:
    """Thread-safe in-memory cache with active TTL eviction and bounded capacity."""

    def __init__(self, max_size: int = 300, ttl_seconds: int = 300, time_fn=None):
        self.max_size = max_size
        self.ttl_seconds = ttl_seconds
        self._time_fn = time_fn or time.time
        self._cache: dict[tuple, tuple] = {}
        self._lock = Lock()

    def _purge_unlocked(self, now: float) -> int:
        expired = [k for k, (_, exp) in self._cache.items() if exp <= now]
        for k in expired:
            del self._cache[k]
        return len(expired)

    def purge_expired(self, now: Optional[float] = None) -> int:
        with self._lock:
            return self._purge_unlocked(self._time_fn() if now is None else now)

    def get(self, key):
        with self._lock:
            now = self._time_fn()
            self._purge_unlocked(now)
            entry = self._cache.get(key)
            if entry is not None:
                val, _ = entry
                return val
            return None

    def set(self, key, value):
        with self._lock:
            now = self._time_fn()
            self._purge_unlocked(now)
            if key not in self._cache and len(self._cache) >= self.max_size:
                to_remove = list(self._cache.keys())[: max(1, self.max_size // 5)]
                for k in to_remove:
                    del self._cache[k]
            self._cache[key] = (value, now + self.ttl_seconds)

    def values(self):
        with self._lock:
            self._purge_unlocked(self._time_fn())
            return [value for value, _ in self._cache.values()]

    def __contains__(self, key):
        return self.get(key) is not None

    def __getitem__(self, key):
        val = self.get(key)
        if val is None:
            raise KeyError(key)
        return val

    def __setitem__(self, key, value):
        self.set(key, value)

    def clear(self):
        with self._lock:
            self._cache.clear()

    def __len__(self):
        with self._lock:
            self._purge_unlocked(self._time_fn())
            return len(self._cache)


NEARBY_CACHE = ExpiringCache(max_size=300, ttl_seconds=300)
SEARCH_CACHE = ExpiringCache(max_size=300, ttl_seconds=300)
CITY_CACHE = ExpiringCache(max_size=200, ttl_seconds=600)
ROUTE_SEGMENT_CACHE = ExpiringCache(max_size=500, ttl_seconds=1800)


def purge_all_places_caches(now: Optional[float] = None) -> int:
    """Proactively evicts expired entries across all places caches without needing reads."""
    return (
        NEARBY_CACHE.purge_expired(now)
        + SEARCH_CACHE.purge_expired(now)
        + CITY_CACHE.purge_expired(now)
        + ROUTE_SEGMENT_CACHE.purge_expired(now)
    )


class ProviderBudget:
    """Per-provider concurrency, sliding-window rate limit, daily UTC budget, timeout & attempts."""

    def __init__(
        self,
        name: str,
        *,
        max_concurrent: int,
        rate_per_window: int,
        rate_window_seconds: float,
        daily_budget: int,
        timeout_seconds: float,
        max_attempts: int = 1,
        mono_fn=None,
        day_fn=None,
    ):
        self.name = name
        self.max_concurrent = max_concurrent
        self.rate_per_window = rate_per_window
        self.rate_window_seconds = rate_window_seconds
        self.daily_budget = daily_budget
        self.timeout_seconds = timeout_seconds
        self.max_attempts = max_attempts
        self._mono_fn = mono_fn or time.monotonic
        self._day_fn = day_fn or (lambda: datetime.now(timezone.utc).strftime("%Y-%m-%d"))
        self._semaphore = BoundedSemaphore(max_concurrent)
        self._lock = Lock()
        self._timestamps: list[float] = []

    def reset(self) -> None:
        with self._lock:
            self._timestamps.clear()

    def try_acquire(self, *, daily_key=None, daily_limit=None) -> tuple[bool, str]:
        with self._lock:
            now = self._mono_fn()
            cutoff = now - self.rate_window_seconds
            while self._timestamps and self._timestamps[0] < cutoff:
                self._timestamps.pop(0)
            if len(self._timestamps) >= self.rate_per_window:
                return False, "provider_rate_limited"
            if not self._semaphore.acquire(blocking=False):
                return False, "provider_busy"
            self._timestamps.append(now)

        try:
            if self.name == "openrouteservice":
                reserved, reason = reserve_ors_call(self.daily_budget, self.rate_per_window)
                if reserved:
                    return True, "ok"
            elif reserve_provider_daily_call(
                daily_key or self.name, self._day_fn(),
                self.daily_budget if daily_limit is None else daily_limit,
            ):
                return True, "ok"
            else:
                reason = "daily_budget_exhausted"
        except Exception:
            # Never include connection details, request data, or credentials in logs.
            logging.getLogger("uvicorn.error").warning("Places provider budget reservation unavailable.")
            reason = "budget_unavailable"
        self.release()
        return False, reason

    def release(self) -> None:
        try:
            self._semaphore.release()
        except ValueError:
            pass


def reserve_provider_daily_call(provider: str, utc_day: str, limit: int) -> bool:
    """Commit one reservation before any network call, even across processes and restarts."""
    with database.engine.begin() as connection:
        if connection.dialect.name == "postgresql":
            connection.execute(text("SET LOCAL lock_timeout = '2s'"))
            connection.execute(text("SET LOCAL statement_timeout = '3s'"))
        reserved = connection.execute(text("""
            INSERT INTO places_provider_daily_budgets (provider, utc_day, reservations)
            SELECT :provider, :utc_day, 1 WHERE :limit > 0
            ON CONFLICT (provider, utc_day) DO UPDATE
                SET reservations = places_provider_daily_budgets.reservations + 1
                WHERE places_provider_daily_budgets.reservations < :limit
            RETURNING reservations
        """), {"provider": provider, "utc_day": utc_day, "limit": limit}).scalar_one_or_none()
    return reserved is not None

def _insert_for(connection, table):
    if connection.dialect.name == "postgresql":
        return pg_insert(table)
    if connection.dialect.name == "sqlite":
        return sqlite_insert(table)
    raise RuntimeError("Unsupported durable places storage")


def _limit_database_wait(connection):
    if connection.dialect.name == "postgresql":
        connection.execute(text("SET LOCAL lock_timeout = '2s'"))
        connection.execute(text("SET LOCAL statement_timeout = '3s'"))


def _lock_ors_budget(connection):
    """The upsert locks one provider row until commit, including the first reservation."""
    _limit_database_wait(connection)
    table = PlacesProviderRollingBudget.__table__
    statement = _insert_for(connection, table).values(
        provider="openrouteservice", reservations=[], blocked_until=0,
    )
    connection.execute(statement.on_conflict_do_update(
        index_elements=[table.c.provider], set_={"provider": statement.excluded.provider},
    ))
    return connection.execute(select(table).where(table.c.provider == "openrouteservice")).one()


def _reservation_time(connection) -> float:
    if connection.dialect.name == "postgresql":
        return float(connection.scalar(text("SELECT EXTRACT(EPOCH FROM clock_timestamp())")))
    return time.time()


def reserve_ors_call(limit: int, rate_limit: int, *, now: Optional[float] = None) -> tuple[bool, str]:
    """Durable rolling 24-hour and 60-second quotas; reserve before contacting ORS."""
    table = PlacesProviderRollingBudget.__table__
    with database.engine.begin() as connection:
        row = _lock_ors_budget(connection)
        current = _reservation_time(connection) if now is None else now
        recent = [stamp for stamp in row.reservations if stamp > current - 86400]
        if row.blocked_until > current:
            return False, "provider_rate_limited"
        if len(recent) >= limit:
            return False, "daily_budget_exhausted"
        if sum(stamp > current - 60 for stamp in recent) >= rate_limit:
            return False, "provider_rate_limited"
        recent.append(current)
        connection.execute(update(table).where(table.c.provider == "openrouteservice").values(reservations=recent))
    return True, "ok"


def block_ors_calls(seconds: int) -> None:
    """Persist provider throttling across requests, processes and restarts."""
    table = PlacesProviderRollingBudget.__table__
    with database.engine.begin() as connection:
        row = _lock_ors_budget(connection)
        connection.execute(update(table).where(table.c.provider == "openrouteservice").values(
            blocked_until=max(row.blocked_until, _reservation_time(connection) + seconds),
        ))


# Conservative per-provider budgets sized for public OSM services & shared VPS.
PROVIDER_BUDGETS: dict[str, ProviderBudget] = {
    # Reserve most of the existing Photon budget for intentional searches.
    "photon_autocomplete": ProviderBudget(
        "photon_autocomplete", max_concurrent=1, rate_per_window=3, rate_window_seconds=10.0,
        daily_budget=400, timeout_seconds=4.0, max_attempts=1,
    ),
    "photon": ProviderBudget(
        "photon", max_concurrent=2, rate_per_window=10, rate_window_seconds=10.0,
        daily_budget=2000, timeout_seconds=4.0, max_attempts=1,
    ),
    "overpass": ProviderBudget(
        "overpass", max_concurrent=2, rate_per_window=4, rate_window_seconds=10.0,
        daily_budget=800, timeout_seconds=5.5, max_attempts=2,
    ),
    "osrm": ProviderBudget(
        "osrm", max_concurrent=1, rate_per_window=1, rate_window_seconds=1.1,
        daily_budget=300, timeout_seconds=5.0, max_attempts=1,
    ),
    "openrouteservice": ProviderBudget(
        "openrouteservice", max_concurrent=2, rate_per_window=30, rate_window_seconds=60.0,
        daily_budget=1800, timeout_seconds=6.0, max_attempts=1,
    ),
    "google": ProviderBudget(
        "google", max_concurrent=2, rate_per_window=10, rate_window_seconds=10.0,
        daily_budget=1000, timeout_seconds=5.0, max_attempts=1,
    ),
}

OVERPASS_MIRROR_BUDGETS = (("overpass_fr", 700), ("overpass_de", 100))
MAX_SEARCH_QUERY_LEN = 120
MAX_NEARBY_MINUTES = 30
MAX_FILTER_KEY_LEN = 50


def _is_cacheable_coord_source(lat: Optional[float], lon: Optional[float], coord_source: Optional[str]) -> bool:
    """Only a canonical public city previously returned by our proxy may anchor a cache."""
    if lat is None or lon is None or coord_source != "city":
        return False
    # Compare against public coordinates from the provider, not a client assertion.
    return any(
        lat == float(f"{city.latitude:.4f}") and lon == float(f"{city.longitude:.4f}")
        for cities in CITY_CACHE.values() for city in cities
    )


def _validate_coords(lat: Optional[float], lon: Optional[float]) -> tuple[Optional[float], Optional[float]]:
    if (lat is None) != (lon is None):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="lat et lon doivent être fournis ensemble.",
        )
    if lat is not None and lon is not None:
        if not math.isfinite(lat) or not math.isfinite(lon) or abs(lat) > 90 or abs(lon) > 180:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Coordonnées invalides.",
            )
    return lat, lon


def _reset_all_provider_budgets() -> None:
    for budget in PROVIDER_BUDGETS.values():
        budget.reset()


def _normalize_city_text(value: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFKD", value.casefold()) if not unicodedata.combining(c)
    ).strip()

router = APIRouter(prefix="/bars", tags=["bars"])


class NoPlacesRedirect(urllib.request.HTTPRedirectHandler):
    # A network redirect would issue another unreserved request. Let the normal fallback handle it.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _http_get_json(url: str, data_encoded: bytes = None, headers: dict = None, timeout: int = 5) -> dict:
    req_headers = {"User-Agent": "PubRush-FastAPI/1.0"}
    if headers:
        req_headers.update(headers)

    req = urllib.request.Request(url, data=data_encoded, headers=req_headers)
    if os.getenv("ALLOW_INSECURE_SSL", "").lower() == "true":
        ssl_context = ssl._create_unverified_context()
    else:
        ssl_context = ssl.create_default_context()

    opener = urllib.request.build_opener(NoPlacesRedirect(), urllib.request.HTTPSHandler(context=ssl_context))
    with opener.open(req, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))

@router.get("/cities", response_model=list[CitySearchResult])
def search_cities_proxy(
    q: str = Query(..., max_length=MAX_SEARCH_QUERY_LEN),
    current_user: User = Depends(get_current_user),
):
    query_str = q.strip()
    if len(query_str) < 2:
        return []

    cache_key = (_normalize_city_text(query_str),)
    cached = CITY_CACHE.get(cache_key)
    if cached is not None:
        return cached

    budget = PROVIDER_BUDGETS["photon"]
    ok, _reason = budget.try_acquire()
    if not ok:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Quota de recherche de villes temporairement atteint.",
        )

    params = [
        ("q", query_str),
        ("limit", "6"),
        ("lang", "fr"),
        ("osm_tag", "place:city"),
        ("osm_tag", "place:town"),
        ("osm_tag", "place:village"),
    ]
    url = f"https://photon.komoot.io/api/?{urllib.parse.urlencode(params)}"
    try:
        data = _http_get_json(url, timeout=budget.timeout_seconds)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Service d'autocomplétion des villes temporairement indisponible.",
        )
    finally:
        budget.release()

    cities: list[CitySearchResult] = []
    seen_ids: set[str] = set()
    for feature in data.get("features", []) if isinstance(data, dict) else []:
        coords = feature.get("geometry", {}).get("coordinates", [])
        props = feature.get("properties", {})
        name = props.get("name")
        if len(coords) < 2 or not name:
            continue
        lon_val, lat_val = coords[0], coords[1]
        if (
            not isinstance(lat_val, (int, float))
            or not isinstance(lon_val, (int, float))
            or not math.isfinite(lat_val)
            or not math.isfinite(lon_val)
            or abs(lat_val) > 90
            or abs(lon_val) > 180
        ):
            continue
        osm_id = props.get("osm_id")
        osm_type = props.get("osm_type")
        county = props.get("county")
        region = props.get("state")
        country = props.get("country") or "France"
        city_id = (
            f"osm:{osm_type}:{osm_id}"
            if osm_id is not None and osm_type
            else ":".join([
                _normalize_city_text(name),
                _normalize_city_text(county or ""),
                _normalize_city_text(region or ""),
                _normalize_city_text(country),
                f"{lat_val:.2f}",
                f"{lon_val:.2f}",
            ])
        )
        if city_id in seen_ids:
            continue
        seen_ids.add(city_id)
        cities.append(
            CitySearchResult(
                id=city_id,
                name=name,
                county=county,
                region=region,
                country=country,
                latitude=float(lat_val),
                longitude=float(lon_val),
            )
        )

    cities = cities[:6]
    CITY_CACHE.set(cache_key, cities)
    return cities


@router.get("/search", response_model=list[BarSearchResult])
def search_bars(
    q: str = Query(..., max_length=MAX_SEARCH_QUERY_LEN),
    lat: Optional[float] = None,
    lon: Optional[float] = None,
    filter_key: Optional[str] = Query(None, max_length=MAX_FILTER_KEY_LEN),
    coord_source: Optional[str] = Query("unknown", max_length=20),
    autocomplete: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _validate_coords(lat, lon)
    query_str = q.strip()
    if len(query_str) < (3 if autocomplete else 2):
        return []

    cacheable = _is_cacheable_coord_source(lat, lon, coord_source)
    # Keys use only verified public city coordinates (four decimals).
    lat_key = round(lat, 4) if lat is not None else None
    lon_key = round(lon, 4) if lon is not None else None
    cache_key = (query_str.lower(), lat_key, lon_key, filter_key) if not autocomplete else (query_str.lower(), lat_key, lon_key, filter_key, "autocomplete")

    if cacheable:
        cached = SEARCH_CACHE.get(cache_key)
        if cached is not None:
            return cached

    # Fetch custom query from DB if filter_key is provided
    google_type = None
    if filter_key:
        filter_obj = db.scalar(select(MapFilter).where(MapFilter.key == filter_key))
        if filter_obj:
            google_type = filter_obj.google_type

    provider = "photon" if autocomplete else os.getenv("PLACE_SEARCH_PROVIDER", "photon").lower()
    results = []

    if provider == "google":
        key = os.getenv("GOOGLE_PLACES_API_KEY")
        if not key:
            provider = "photon"
        else:
            results = search_google_places(query_str, lat, lon, key, google_type, filter_key)

    if provider == "photon":
        if autocomplete:
            budget = PROVIDER_BUDGETS["photon_autocomplete"]
            ok, _ = budget.try_acquire()
            if not ok:
                raise HTTPException(429, "Limite des suggestions atteinte.")
            try:
                # The existing Photon provider budget still applies to every call.
                results = search_photon(query_str, lat, lon, "venue")
            finally:
                budget.release()
        else:
            results = search_photon(query_str, lat, lon, filter_key)

    # Prioritize/only show results in the user's city (within 35 km) if possible
    if lat is not None and lon is not None and results:
        local_results = []
        for r in results:
            dlat = math.radians(r.latitude - lat)
            dlon = math.radians(r.longitude - lon)
            a = math.sin(dlat / 2)**2 + math.cos(math.radians(lat)) * math.cos(math.radians(r.latitude)) * math.sin(dlon / 2)**2
            c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
            dist_km = 6371.0 * c
            if dist_km <= 35.0:
                local_results.append(r)
        if local_results:
            results = local_results

    if autocomplete:
        results = results[:3]
    _register_public_venues(results)
    if cacheable:
        SEARCH_CACHE.set(cache_key, results)
    return results

def search_photon(q: str, lat: Optional[float], lon: Optional[float], filter_key: Optional[str] = None, *, timeout: float = 5):
    query_params = {"q": q, "limit": 15}  # Request slightly more to allow filtering
    if filter_key == "venue":
        query_params["osm_tag"] = [f"amenity:{kind}" for kind in (
            "pub", "bar", "biergarten", "nightclub", "restaurant", "fast_food", "cafe", "food_court",
        )]
    elif filter_key == 'bar':
        query_params['osm_tag'] = ['amenity:pub', 'amenity:bar', 'amenity:biergarten', 'amenity:nightclub']
    elif filter_key == 'food':
        query_params['osm_tag'] = ['amenity:restaurant', 'amenity:fast_food', 'amenity:cafe', 'amenity:food_court']
    if lat is not None and lon is not None:
        query_params["lat"] = str(lat)
        query_params["lon"] = str(lon)
        query_params["location_bias_scale"] = "0.2"

    url = f"https://photon.komoot.io/api/?{urllib.parse.urlencode(query_params, doseq=True)}"
    budget = PROVIDER_BUDGETS["photon"]
    ok, _reason = budget.try_acquire()
    if not ok:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Quota de recherche cartographique temporairement atteint.",
        )
    try:
        data = _http_get_json(url, timeout=min(timeout, budget.timeout_seconds))
            
        results = []
        for feature in data.get("features", []):
            coords = feature.get("geometry", {}).get("coordinates", [])
            props = feature.get("properties", {})
            
            if len(coords) < 2 or not props.get("name"):
                continue
                
            osm_key = props.get("osm_key", "")
            osm_val = props.get("osm_value", "")
            
            # If a filter is active, check if it matches the osm_key/osm_value
            if filter_key:
                # Dynamic matching rules
                if filter_key == "venue":
                    if not (osm_key == "amenity" and osm_val in (
                        "pub", "bar", "biergarten", "nightclub", "restaurant", "fast_food", "cafe", "food_court",
                    )):
                        continue
                elif filter_key == "bar":
                    if not (osm_key == "amenity" and osm_val in ["pub", "bar", "biergarten", "nightclub"]):
                        continue
                elif filter_key == "food":
                    if not (osm_key == "amenity" and osm_val in ["restaurant", "fast_food", "cafe", "food_court"]):
                        continue
                elif filter_key == "first_aid":
                    if not ((osm_key == "amenity" and osm_val in ["hospital", "first_aid"]) or 
                            (osm_key == "emergency" and osm_val in ["first_aid_station"])):
                        continue
                elif filter_key == "challenge":
                    if not ((osm_key == "amenity" and osm_val in ["townhall", "community_centre"]) or 
                            osm_key in ["historic", "tourism"] or osm_val in ["monument", "landmark"]):
                        continue
                elif filter_key == "partner_restaurant":
                    if not (osm_key == "amenity" and osm_val == "restaurant"):
                        continue
                
                stop_type = ("bar" if osm_val in ("bar", "pub", "biergarten", "nightclub") else "food") if filter_key == "venue" else filter_key
            else:
                stop_type = "bar" if osm_val in ["bar", "pub", "biergarten", "nightclub"] else "food"
            
            venue = BarSearchResult(
                    name=props.get("name"),
                    street=props.get("street"),
                    city=props.get("city"),
                    country=props.get("country"),
                    latitude=coords[1],
                    longitude=coords[0],
                    stop_type=stop_type
                )
            _set_osm_public_source(venue, props.get("osm_type"), props.get("osm_id"), osm_key, osm_val)
            results.append(venue)
        return NearbyResults(results[:10], provider="photon", raw_count=len(data.get("features", [])),
                             limited=True, reason="photon_geocoder", filtered_count=len(results))
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Service de recherche cartographique temporairement indisponible.",
        )
    finally:
        budget.release()

def search_google_places(q: str, lat: Optional[float], lon: Optional[float], key: str, google_type: Optional[str] = None, filter_key: Optional[str] = None):
    query_params = {
        "query": q,
        "key": key,
        "language": "fr"
    }
    if google_type:
        query_params["type"] = google_type

    if lat is not None and lon is not None:
        query_params["location"] = f"{lat},{lon}"
        query_params["radius"] = "5000"

    url = f"https://maps.googleapis.com/maps/api/place/textsearch/json?{urllib.parse.urlencode(query_params)}"
    budget = PROVIDER_BUDGETS["google"]
    ok, _reason = budget.try_acquire()
    if not ok:
        return search_photon(q, lat, lon, filter_key)
    try:
        data = _http_get_json(url, timeout=budget.timeout_seconds)
            
        status_google = data.get("status")
        if status_google not in ["OK", "ZERO_RESULTS"]:
            raise Exception(f"Google API error status: {status_google}")
            
        results = []
        for result in data.get("results", []):
            loc = result.get("geometry", {}).get("location", {})
            lat_val = loc.get("lat")
            lon_val = loc.get("lng")
            
            if lat_val is None or lon_val is None or not result.get("name"):
                continue
                
            address = result.get("formatted_address", "")
            street = None
            city = None
            country = None
            
            parts = [p.strip() for p in address.split(",")]
            if len(parts) >= 1:
                street = parts[0]
            if len(parts) >= 2:
                city_part = parts[1]
                city_words = city_part.split()
                city = " ".join([w for w in city_words if not w.isdigit()])
            if len(parts) >= 3:
                country = parts[2]
                
            types = result.get("types", [])
            is_bar = "bar" in types or "night_club" in types
            
            if not is_bar and ("restaurant" in types or "cafe" in types or "food" in types):
                computed_stop_type = "food"
            else:
                computed_stop_type = "bar" if is_bar else "food"

            if filter_key:
                if filter_key == "bar" and not is_bar:
                    continue
                if filter_key == "food" and is_bar:
                    continue
                stop_type = filter_key if filter_key not in ["bar", "food"] else computed_stop_type
            else:
                stop_type = computed_stop_type
                
            results.append(
                BarSearchResult(
                    name=result.get("name"),
                    street=street,
                    city=city,
                    country=country,
                    latitude=lat_val,
                    longitude=lon_val,
                    stop_type=stop_type
                )
            )
        return results
    except Exception:
        # Silent fallback to Photon if Google request fails
        return search_photon(q, lat, lon, filter_key)
    finally:
        budget.release()

def get_straight_line_walking_minutes(lat1: float, lon1: float, lat2: float, lon2: float) -> int:
    """
    Computes straight-line (Haversine) distance and translates it to walking minutes
    based on a realistic urban pedestrian speed of 4.8 km/h.
    """
    R_earth = 6371.0  # Earth radius in km
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2)**2
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    dist_km = R_earth * c
    hours = dist_km / 4.8  # 4.8 km/h walking speed (brisk urban profile matching Google Maps)
    return max(1, int(round(hours * 60.0)))


def distance_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    rad = math.radians
    a = (math.sin(rad(lat2 - lat1) / 2) ** 2 + math.cos(rad(lat1)) *
         math.cos(rad(lat2)) * math.sin(rad(lon2 - lon1) / 2) ** 2)
    return 6371000 * 2 * math.asin(math.sqrt(min(1, a)))


def _venue_name(name: str) -> str:
    return ''.join(c for c in unicodedata.normalize('NFKD', name.casefold())
                   if not unicodedata.combining(c)).strip()


def _unique_nearby(results: list[BarSearchResult]) -> list[BarSearchResult]:
    # Only merge coincident OSM representations of the same named venue.
    # Two branches with the same name or adjacent, differently named bars stay distinct.
    unique = []
    for result in results:
        if not any(_venue_name(result.name) == _venue_name(other.name) and
                   (not result.street or not other.street or result.street == other.street) and
                   distance_meters(result.latitude, result.longitude, other.latitude, other.longitude) <= 10
                   for other in unique):
            unique.append(result)
    return unique

# Per-process admission limit; busy provider leaves durations unknown.
_WALKING_REQUEST_LOCK = Lock()
_walking_next_request_at = 0.0
WALKING_BASE_URL = "https://routing.openstreetmap.de/routed-foot"


def _walking_routing_enabled() -> bool:
    # This demo is reserved for an explicit private test, never the production deployment.
    return (os.getenv("ENVIRONMENT", "development").lower() != "production" and
            os.getenv("WALKING_ROUTING_ENABLED", "").lower() == "true")


def compute_real_walking_times(lat: float, lon: float, candidates: list[BarSearchResult]) -> list[BarSearchResult]:
    global _walking_next_request_at
    if not candidates:
        return []
    for candidate in candidates:
        candidate.estimated_minutes = None
    # The public demo is not eligible by default for substantial commercial routing use.
    if not _walking_routing_enabled():
        return candidates
    # Query all search candidates in one matrix, so unqueried Haversine times cannot outrank routes.
    coords = ";".join([f"{lon},{lat}"] + [f"{c.longitude},{c.latitude}" for c in candidates])
    radiuses = ";".join(["75"] * (len(candidates) + 1))
    url = f"{WALKING_BASE_URL}/table/v1/foot/{coords}?sources=0&radiuses={radiuses}"
    with _WALKING_REQUEST_LOCK:
        now = time.monotonic()
        if now < _walking_next_request_at:
            return candidates
        _walking_next_request_at = now + 1.1
    osrm_budget = PROVIDER_BUDGETS["osrm"]
    ok, _reason = osrm_budget.try_acquire()
    if not ok:
        return candidates
    try:
        data = _http_get_json(url, timeout=osrm_budget.timeout_seconds)
        durations = data.get("durations")
        if data.get("code") != "Ok" or not isinstance(durations, list) or len(durations) != 1:
            return candidates
        row = durations[0]
        if not isinstance(row, list) or len(row) != len(candidates) + 1:
            return candidates
        if any(value is not None and (isinstance(value, bool) or not isinstance(value, (int, float)) or
               not math.isfinite(value) or value < 0) for value in row):
            return candidates
        reachable = []
        for candidate, seconds in zip(candidates, row[1:]):
            if seconds is None:
                continue  # Explicitly unreachable; never substitute a straight-line time.
            candidate.estimated_minutes = max(1, int(round(seconds / 60)))
            reachable.append(candidate)
        return reachable
    except Exception:
        return candidates  # Network failure: retain unknown durations, unchanged API schema.
    finally:
        osrm_budget.release()

@router.get("/nearby", response_model=list[BarSearchResult])
def get_nearby_bars(
    lat: float,
    lon: float,
    max_travel_time_minutes: int = Query(..., le=MAX_NEARBY_MINUTES),
    filter_key: Optional[str] = Query(None, max_length=MAX_FILTER_KEY_LEN),
    coord_source: Optional[str] = Query("unknown", max_length=20),
    response: Response = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _validate_coords(lat, lon)
    if max_travel_time_minutes <= 0:
        return _nearby_response(NearbyResults(), response)

    cacheable = _is_cacheable_coord_source(lat, lon, coord_source)
    # Keys use only verified public city coordinates (four decimals).
    cache_key = (round(lat, 4), round(lon, 4), max_travel_time_minutes, filter_key,
                 _walking_routing_enabled(), WALKING_BASE_URL)
    if cacheable:
        cached = NEARBY_CACHE.get(cache_key)
        if cached is not None:
            return _nearby_response(cached, response, cached=True)

    # Calculate travel distance limit: 4.8 km/h = 80 meters per minute
    radius = int(80.0 * max_travel_time_minutes)

    # Fetch custom query from DB if filter_key is provided
    osm_query = None
    google_type = None
    if filter_key:
        filter_obj = db.scalar(select(MapFilter).where(MapFilter.key == filter_key))
        if filter_obj:
            osm_query = filter_obj.osm_query
            google_type = filter_obj.google_type

    provider = os.getenv("PLACE_SEARCH_PROVIDER", "photon").lower()
    candidates = []
    if provider == "google":
        key = os.getenv("GOOGLE_PLACES_API_KEY")
        if not key:
            candidates = search_overpass_nearby(lat, lon, radius, osm_query, filter_key)
        else:
            candidates = search_google_nearby(lat, lon, radius, key, google_type, filter_key)
    else:
        candidates = search_overpass_nearby(lat, lon, radius, osm_query, filter_key)

    # Retain supplier status while the existing filtering/routing produces new lists.
    diagnostics = dict(provider=getattr(candidates, "provider", "google" if provider == "google" else "unknown"),
                       raw_count=getattr(candidates, "raw_count", len(candidates)),
                       limited=getattr(candidates, "limited", False),
                       reason=getattr(candidates, "reason", "unknown"))

    # Compute real walking times when enabled
    candidates = compute_real_walking_times(lat, lon, _unique_nearby(candidates))

    filtered_results = []
    for c in candidates:
        if c.estimated_minutes is not None:
            # Duration from the explicit pedestrian graph
            if c.estimated_minutes <= max_travel_time_minutes:
                filtered_results.append(c)
        else:
            # Straight-line prefilter only; duration remains unknown to the client
            if distance_meters(lat, lon, c.latitude, c.longitude) <= radius:
                filtered_results.append(c)

    filtered_results.sort(key=lambda x: (
        x.estimated_minutes is None, x.estimated_minutes if x.estimated_minutes is not None else math.inf,
        distance_meters(lat, lon, x.latitude, x.longitude), x.name.casefold()))
    res = NearbyResults(filtered_results[:50], **diagnostics, filtered_count=len(filtered_results))

    # Conservative privacy policy: never cache personal GPS or uncertain provenance.
    routing_complete = (not _walking_routing_enabled()) or all(c.estimated_minutes is not None for c in res)
    if cacheable and len(res) > 0 and not res.limited and routing_complete:
        NEARBY_CACHE.set(cache_key, res)
    _register_public_venues(res)

    return _nearby_response(res, response)

def search_overpass_nearby(lat: float, lon: float, radius: int, osm_query: Optional[str] = None, filter_key: Optional[str] = None):
    # Fetch the whole local inventory. A provider-side cap is by OSM ID, never by distance.
    # nwr: fetches Nodes, Ways, and Relations (supports polygon centers for large venues)
    # amenity regex filtering: extremely fast single-pass match
    # out center: computes gravity center coordinates for polygonal elements automatically
    
    # Target queries per filter_key to minimize Overpass payload and execution latency.
    # When filter_key == 'bar', targeting dedicated bars/pubs and food venues with explicit bar/brewery/alcohol tags
    # matches 100% of the parser's is_bar criteria while keeping latency ~1.5s instead of ~13s.
    if filter_key == 'bar':
        overpass_statements = (
            f'nwr["amenity"~"^(pub|bar|biergarten|taphouse|nightclub)$"]["name"](around:{radius},{lat},{lon});\n'
            f'      nwr["bar"="yes"]["name"](around:{radius},{lat},{lon});\n'
            f'      nwr["amenity"~"^(restaurant|cafe|fast_food)$"]["brewery"~"^(yes|microbrewery)$"]["name"](around:{radius},{lat},{lon});\n'
            f'      nwr["amenity"~"^(restaurant|cafe|fast_food)$"]["drink:beer"="yes"]["name"](around:{radius},{lat},{lon});\n'
            f'      nwr["amenity"~"^(restaurant|cafe|fast_food)$"]["drink:alcohol"="yes"]["name"](around:{radius},{lat},{lon});'
        )
    elif filter_key == 'food':
        overpass_statements = (
            f'nwr["amenity"~"^(restaurant|cafe|fast_food|food_court)$"]["name"](around:{radius},{lat},{lon});'
        )
    elif filter_key is None:
        overpass_statements = (
            f'nwr["amenity"~"^(pub|bar|biergarten|taphouse|nightclub|restaurant|cafe|fast_food|food_court)$"]["name"](around:{radius},{lat},{lon});'
        )
    elif osm_query:
        cleaned = osm_query.strip()
        if re.match(r'^[a-zA-Z0-9_\[\]"\'=~^$|:\s\-]+$', cleaned) and not any(c in cleaned for c in (";", ")", "(")):
            query_body = cleaned
        else:
            query_body = 'nwr["amenity"~"^(pub|bar|restaurant)$"]'
        overpass_statements = f'{query_body}["name"](around:{radius},{lat},{lon});'
    else:
        overpass_statements = f'nwr["amenity"~"^(pub|bar|restaurant)$"]["name"](around:{radius},{lat},{lon});'
    
    overpass_query = f"""
    [out:json][timeout:6];
    (
      {overpass_statements}
    );
    out center;
    """
    
    # At most one primary, one backup and one Photon call. No mirror fan-out/retry loop.
    servers = [
        "https://overpass.openstreetmap.fr/api/interpreter",
        "https://overpass-api.de/api/interpreter",
    ]
    data_encoded = urllib.parse.urlencode({"data": overpass_query}).encode("utf-8")
    deadline = time.monotonic() + 9
    res_data = None
    failure = "overpass_unavailable"
    overpass_budget = PROVIDER_BUDGETS["overpass"]
    for idx, server in enumerate(servers[: overpass_budget.max_attempts]):
        remaining = deadline - time.monotonic()
        if remaining <= 1.0:
            break
        mirror_key, mirror_limit = OVERPASS_MIRROR_BUDGETS[idx]
        ok, budget_reason = overpass_budget.try_acquire(daily_key=mirror_key, daily_limit=mirror_limit)
        if not ok:
            failure = budget_reason
            if budget_reason == "daily_budget_exhausted":
                continue
            break
        # Primary mirror gets adequate time to respond (up to 5.5s); backup mirror gets up to 2.5s.
        # Reserves remaining time for the bounded Photon fallback.
        max_mirror_timeout = 5.5 if idx == 0 else 2.5
        reserved_for_later = 3.0 if idx == 0 else 1.0
        server_timeout = min(max_mirror_timeout, max(1.0, remaining - reserved_for_later))
        try:
            data = _http_get_json(server, data_encoded=data_encoded,
                                  headers={"Content-Type": "application/x-www-form-urlencoded"},
                                  timeout=server_timeout)
            # Even an empty or warning-only partial response must not masquerade as complete.
            if isinstance(data, dict) and data.get("remark"):
                failure = "overpass_partial"
                logging.getLogger("uvicorn.error").info(
                    "places.provider provider=overpass raw=%d accepted=0 reason=partial",
                    len(data.get("elements", [])) if isinstance(data.get("elements"), list) else 0,
                )
                continue
            if isinstance(data, dict) and isinstance(data.get("elements"), list):
                res_data = data
                break
        except Exception:
            # Do not log provider URLs, queries or exception strings.
            continue
        finally:
            overpass_budget.release()

    def photon_fallback(reason):
        remaining = deadline - time.monotonic()
        if remaining > 0:
            try:
                fallback = search_photon(filter_key or "bar", lat, lon, filter_key or "bar",
                                         timeout=min(3, remaining))
                return NearbyResults(fallback, provider="photon",
                                     raw_count=getattr(fallback, "raw_count", len(fallback)),
                                     limited=True, reason=reason)
            except HTTPException as exc:
                if exc.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
                    return NearbyResults(provider="none", limited=True, reason="provider_rate_limited")
            except Exception:
                pass
        return NearbyResults(provider="none", limited=True, reason="providers_unavailable")

    if res_data is None:
        return photon_fallback(failure)

    try:
        results = []
        for element in res_data.get("elements", []):
            # 'lat' and 'lon' are root fields for Node elements, but reside in 'center' for Way or Relation elements
            el_lat = element.get("lat", element.get("center", {}).get("lat"))
            el_lon = element.get("lon", element.get("center", {}).get("lon"))
            tags = element.get("tags", {})
            name = tags.get("name")
            
            if el_lat is None or el_lon is None or not name:
                continue
            if (not isinstance(el_lat, (int, float)) or not isinstance(el_lon, (int, float)) or
                    not math.isfinite(el_lat) or not math.isfinite(el_lon) or
                    abs(el_lat) > 90 or abs(el_lon) > 180):
                continue
            if any(tags.get(key) == 'yes' for key in ('disused', 'abandoned', 'demolished')):
                continue
                
            amenity = tags.get("amenity", "")
            
            # Strict Bar vs Restaurant taxonomy
            is_bar = False
            if amenity in ["bar", "pub", "biergarten", "taphouse", "nightclub"]:
                is_bar = True
            elif amenity in ["restaurant", "cafe", "fast_food"]:
                # Tolerate only if there is explicit bar/brewery activity
                if (
                    tags.get("bar") == "yes"
                    or tags.get("brewery") in ["yes", "microbrewery"]
                    or tags.get("drink:beer") == "yes"
                    or tags.get("drink:alcohol") == "yes"
                ):
                    is_bar = True
            elif tags.get("bar") == "yes":
                is_bar = True

            computed_stop_type = "bar" if is_bar else "food"

            if filter_key:
                if filter_key == "bar" and not is_bar:
                    continue
                if filter_key == "food" and amenity not in ["restaurant", "cafe", "fast_food", "food_court"]:
                    continue
                stop_type = filter_key
            else:
                stop_type = computed_stop_type
            
            street_name = tags.get("addr:street") or tags.get("contact:street")
            number = tags.get("addr:housenumber") or tags.get("contact:housenumber")
            street = ' '.join(part for part in (number, street_name) if part) or None
            city = tags.get("addr:city")
            country = tags.get("addr:country")
            
            venue = BarSearchResult(
                    name=name,
                    street=street,
                    city=city,
                    country=country,
                    latitude=el_lat,
                    longitude=el_lon,
                    stop_type=stop_type
                )
            public_key = "amenity" if tags.get("access") not in {"private", "no"} else ""
            _set_osm_public_source(venue, element.get("type"), element.get("id"), public_key, amenity)
            results.append(venue)
        return NearbyResults(results, raw_count=len(res_data["elements"]))
    except Exception:
        return photon_fallback("overpass_invalid")

def search_google_nearby(lat: float, lon: float, radius: int, key: str, google_type: Optional[str] = None, filter_key: Optional[str] = None):
    query_params = {
        "location": f"{lat},{lon}",
        "radius": str(radius),
        "type": google_type or "bar",
        "key": key,
        "language": "fr"
    }
    
    url = f"https://maps.googleapis.com/maps/api/place/nearbysearch/json?{urllib.parse.urlencode(query_params)}"
    budget = PROVIDER_BUDGETS["google"]
    ok, _reason = budget.try_acquire()
    if not ok:
        return search_overpass_nearby(lat, lon, radius, None, filter_key)
    try:
        data = _http_get_json(url, timeout=budget.timeout_seconds)
            
        status_google = data.get("status")
        if status_google not in ["OK", "ZERO_RESULTS"]:
            raise Exception(f"Google API error status: {status_google}")
            
        results = []
        for result in data.get("results", []):
            loc = result.get("geometry", {}).get("location", {})
            lat_val = loc.get("lat")
            lon_val = loc.get("lng")
            
            if lat_val is None or lon_val is None or not result.get("name"):
                continue
                
            types = result.get("types", [])
            is_bar = "bar" in types or "night_club" in types
            
            if not is_bar and ("restaurant" in types or "cafe" in types or "food" in types):
                computed_stop_type = "food"
            else:
                computed_stop_type = "bar" if is_bar else "food"

            if filter_key:
                if filter_key == "bar" and not is_bar:
                    continue
                if filter_key == "food" and is_bar:
                    continue
                stop_type = filter_key if filter_key not in ["bar", "food"] else computed_stop_type
            else:
                stop_type = computed_stop_type
                
            vicinity = result.get("vicinity", "")
            
            results.append(
                BarSearchResult(
                    name=result.get("name"),
                    street=vicinity if vicinity else None,
                    city=None,
                    country=None,
                    latitude=lat_val,
                    longitude=lon_val,
                    stop_type=stop_type
                )
            )
        return results
    except Exception:
        return search_overpass_nearby(lat, lon, radius, None, filter_key)
    finally:
        budget.release()


# ---------------------------------------------------------------------------
# Mutualized Pedestrian Routing (openrouteservice + Haversine fallback)
# ---------------------------------------------------------------------------

OPENROUTESERVICE_DEFAULT_URL = "https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson"
OPENROUTESERVICE_ATTRIBUTION = "© openrouteservice by HeiGIT | Data from OpenStreetMap"
# Official hosted ORS Directions V2 public limit AND PubRush max barathon stops.
MAX_ROUTE_WAYPOINTS = 50
# Justified pedestrian snapping tolerance: OSM building centroids/entrances across plazas can sit
# ~100-150 m from the nearest routable footway edge. Anything farther is rejected as incoherent.
ORS_SNAP_TOLERANCE_METERS = 150
# Hard cap on additional split calls per HTTP request when a grouped chain fails.
MAX_CHAIN_RECOVERY_CALLS = 4
ROUTE_REQUEST_DEADLINE_SECONDS = 25
PUBLIC_ROUTE_STOP_TYPES = frozenset({"bar", "food"})


class RouteCoord(BaseModel):
    latitude: float
    longitude: float


class RouteWaypoint(RouteCoord):
    stop_type: Optional[str] = None


class RouteRequest(BaseModel):
    waypoints: list[RouteWaypoint] = Field(default_factory=list, max_length=MAX_ROUTE_WAYPOINTS)
    barathon_id: Optional[int] = None
    stop_ids: Optional[list[int]] = Field(default=None, max_length=MAX_ROUTE_WAYPOINTS)


class RouteSegmentResponse(BaseModel):
    status: str  # "walking" | "straight_line" | "unavailable"
    coordinates: list[RouteCoord]
    duration_minutes: Optional[int] = None
    distance_meters: Optional[int] = None
    provider: str  # "openrouteservice" | "haversine" | "none"


class RouteSummaryResponse(BaseModel):
    total_distance_meters: int
    total_duration_minutes: int
    walking_count: int
    straight_line_count: int
    unavailable_count: int
    is_partial: bool
    mode: str  # "walking" | "estimated" | "mixed" | "unavailable" | "empty"


class RouteResponse(BaseModel):
    segments: list[RouteSegmentResponse]
    summary: RouteSummaryResponse
    provider: str  # "openrouteservice" | "haversine" | "mixed" | "none"
    reason: str
    attribution: Optional[str] = None


# Restrict routing evidence to explicitly tagged public food/drink establishments.
PUBLIC_OSM_AMENITIES = frozenset({
    "pub", "bar", "biergarten", "taphouse", "nightclub", "restaurant", "cafe", "fast_food", "food_court",
})


def _public_venue_key(lat: float, lon: float) -> tuple[Decimal, Decimal]:
    # Match the persisted BarathonStop Numeric(9, 6) representation exactly.
    return tuple(Decimal(str(value)).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP) for value in (lat, lon))


def _set_osm_public_source(venue: BarSearchResult, source_type, source_id, osm_key, osm_value) -> None:
    source_kind = {"N": "node", "W": "way", "R": "relation", "node": "node", "way": "way", "relation": "relation"}.get(source_type)
    if source_kind and isinstance(source_id, int) and not isinstance(source_id, bool) and source_id > 0:
        category = osm_value if osm_key == "amenity" and osm_value in PUBLIC_OSM_AMENITIES else None
        venue._public_source = (f"osm:{source_kind}:{source_id}", category)


def _register_public_venues(venues) -> None:
    """Persist only provider-proven OSM identities, coordinates and categories; never search origins."""
    records = {}
    revoked = set()
    for venue in venues or ():
        proof = getattr(venue, "_public_source", None)
        if not proof:
            continue
        if proof[1] not in PUBLIC_OSM_AMENITIES:
            revoked.add(proof[0])
            continue
        coord = RouteCoord(latitude=venue.latitude, longitude=venue.longitude)
        if not _valid_coord(coord):
            continue
        lat, lon = _public_venue_key(coord.latitude, coord.longitude)
        records[proof[0]] = dict(source_id=proof[0], category=proof[1], latitude=lat, longitude=lon)
    for source_id in revoked:
        records.pop(source_id, None)
    if not records and not revoked:
        return
    table = PlacesPublicVenue.__table__
    try:
        with database.engine.begin() as connection:
            _limit_database_wait(connection)
            if revoked:
                connection.execute(delete(table).where(table.c.source_id.in_(revoked)))
            if records:
                statement = _insert_for(connection, table).values([records[key] for key in sorted(records)])
                connection.execute(statement.on_conflict_do_update(
                    index_elements=[table.c.source_id],
                    set_={column: getattr(statement.excluded, column) for column in ("category", "latitude", "longitude")},
                ))
    except Exception:
        # Search can still return venues. Routing remains fail-closed without durable proof.
        logging.getLogger("uvicorn.error").warning("Public venue proof storage unavailable.")


def _verified_public_coordinates(waypoints: list[RouteCoord]) -> set[tuple[Decimal, Decimal]]:
    keys = {_public_venue_key(w.latitude, w.longitude) for w in waypoints if _valid_coord(w)}
    if not keys:
        return set()
    table = PlacesPublicVenue.__table__
    try:
        with database.engine.begin() as connection:
            _limit_database_wait(connection)
            return set(connection.execute(select(table.c.latitude, table.c.longitude).where(
                tuple_(table.c.latitude, table.c.longitude).in_(keys),
                table.c.category.in_(PUBLIC_OSM_AMENITIES),
            )).tuples())
    except Exception:
        logging.getLogger("uvicorn.error").warning("Public venue proof lookup unavailable.")
        return set()


def _ors_api_key() -> str:
    return os.getenv("OPENROUTESERVICE_API_KEY", "").strip()


def _ors_url() -> str:
    return os.getenv("OPENROUTESERVICE_DIRECTIONS_URL", OPENROUTESERVICE_DEFAULT_URL).strip() or OPENROUTESERVICE_DEFAULT_URL


def _ors_status() -> str:
    if os.getenv("OPENROUTESERVICE_ENABLED", "false").strip().lower() != "true":
        return "disabled"
    if not _ors_api_key():
        return "not_configured"
    return "enabled"


def _ors_enabled() -> bool:
    return _ors_status() == "enabled"


def _valid_coord(coord: RouteCoord) -> bool:
    return (
        math.isfinite(coord.latitude)
        and math.isfinite(coord.longitude)
        and abs(coord.latitude) <= 90
        and abs(coord.longitude) <= 180
    )


def _haversine_distance_meters(a: RouteCoord, b: RouteCoord) -> int:
    rad = math.radians
    dlat = rad(b.latitude - a.latitude)
    dlon = rad(b.longitude - a.longitude)
    h = (
        math.sin(dlat / 2) ** 2
        + math.cos(rad(a.latitude)) * math.cos(rad(b.latitude)) * math.sin(dlon / 2) ** 2
    )
    return int(round(6371000.0 * 2.0 * math.asin(math.sqrt(min(1.0, h)))))


def _build_straight_line_segment(a: RouteCoord, b: RouteCoord) -> RouteSegmentResponse:
    if not _valid_coord(a) or not _valid_coord(b):
        return RouteSegmentResponse(
            status="unavailable",
            coordinates=[],
            duration_minutes=None,
            distance_meters=None,
            provider="none",
        )
    dist_m = _haversine_distance_meters(a, b)
    minutes = max(1, int(round((dist_m / 1000.0) / 4.8 * 60.0)))
    return RouteSegmentResponse(
        status="straight_line",
        coordinates=[
            RouteCoord(latitude=a.latitude, longitude=a.longitude),
            RouteCoord(latitude=b.latitude, longitude=b.longitude),
        ],
        duration_minutes=minutes,
        distance_meters=dist_m,
        provider="haversine",
    )


def _route_segment_cache_key(a: RouteCoord, b: RouteCoord) -> tuple:
    return (
        *_public_venue_key(a.latitude, a.longitude),
        *_public_venue_key(b.latitude, b.longitude),
        "foot-walking",
    )


def _summarize_route_segments(segments: list[RouteSegmentResponse]) -> RouteSummaryResponse:
    if not segments:
        return RouteSummaryResponse(
            total_distance_meters=0,
            total_duration_minutes=0,
            walking_count=0,
            straight_line_count=0,
            unavailable_count=0,
            is_partial=False,
            mode="empty",
        )
    walking_count = sum(1 for s in segments if s.status == "walking")
    straight_count = sum(1 for s in segments if s.status == "straight_line")
    unavailable_count = sum(1 for s in segments if s.status == "unavailable")
    total_dist = sum(s.distance_meters or 0 for s in segments if s.status != "unavailable")
    total_dur = sum(s.duration_minutes or 0 for s in segments if s.status != "unavailable")

    if walking_count == len(segments):
        mode = "walking"
    elif straight_count > 0 and walking_count == 0 and unavailable_count == 0:
        mode = "estimated"
    elif walking_count > 0 or straight_count > 0:
        mode = "mixed"
    else:
        mode = "unavailable"

    is_partial = unavailable_count > 0 and (walking_count > 0 or straight_count > 0)
    return RouteSummaryResponse(
        total_distance_meters=total_dist,
        total_duration_minutes=total_dur,
        walking_count=walking_count,
        straight_line_count=straight_count,
        unavailable_count=unavailable_count,
        is_partial=is_partial,
        mode=mode,
    )


def _fetch_ors_chain(chain: list[RouteCoord]) -> tuple[Optional[list[RouteSegmentResponse]], str]:
    """Fetch a contiguous chain of verified public waypoints from openrouteservice in one call."""
    ors_state = _ors_status()
    if ors_state != "enabled":
        return None, ors_state
    if len(chain) < 2:
        return [], "ok"

    budget = PROVIDER_BUDGETS["openrouteservice"]
    ok, reason = budget.try_acquire()
    if not ok:
        return None, reason

    api_key = _ors_api_key()
    payload = json.dumps({
        "coordinates": [[c.longitude, c.latitude] for c in chain],
        "instructions": True,  # ORS omits segment metrics when instructions are disabled.
    }).encode("utf-8")
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Accept": "application/json, application/geo+json",
        "Authorization": api_key,
    }
    try:
        data = _http_get_json(_ors_url(), data_encoded=payload, headers=headers, timeout=budget.timeout_seconds)
        features = data.get("features")
        if not isinstance(features, list) or not features:
            return None, "provider_error"
        feature = features[0]
        geometry = feature.get("geometry") or {}
        if geometry.get("type") != "LineString":
            return None, "provider_error"
        raw_coords = geometry.get("coordinates")
        if not isinstance(raw_coords, list) or len(raw_coords) < 2:
            return None, "provider_error"

        parsed_coords: list[RouteCoord] = []
        for pair in raw_coords:
            if (
                not isinstance(pair, (list, tuple))
                or len(pair) < 2
                or isinstance(pair[0], bool)
                or isinstance(pair[1], bool)
                or not isinstance(pair[0], (int, float))
                or not isinstance(pair[1], (int, float))
            ):
                return None, "provider_error"
            rc = RouteCoord(latitude=float(pair[1]), longitude=float(pair[0]))
            if not _valid_coord(rc):
                return None, "provider_error"
            parsed_coords.append(rc)

        props = feature.get("properties") or {}
        raw_segments = props.get("segments")
        way_points = props.get("way_points")
        expected_seg_count = len(chain) - 1
        if (
            not isinstance(raw_segments, list)
            or len(raw_segments) != expected_seg_count
            or not isinstance(way_points, list)
            or len(way_points) != len(chain)
            or any(isinstance(wp, bool) or not isinstance(wp, int) for wp in way_points)
            or way_points[0] != 0
            or way_points[-1] != len(parsed_coords) - 1
        ):
            return None, "provider_error"

        out: list[RouteSegmentResponse] = []
        for idx, raw_seg in enumerate(raw_segments):
            dist = raw_seg.get("distance")
            dur = raw_seg.get("duration")
            start_wp = way_points[idx]
            end_wp = way_points[idx + 1]
            if (
                isinstance(dist, bool) or not isinstance(dist, (int, float)) or not math.isfinite(dist) or dist < 0
                or isinstance(dur, bool) or not isinstance(dur, (int, float)) or not math.isfinite(dur) or dur < 0
                or start_wp < 0 or end_wp <= start_wp or end_wp >= len(parsed_coords)
            ):
                return None, "provider_error"

            seg_coords = parsed_coords[start_wp:end_wp + 1]
            if len(seg_coords) < 2:
                return None, "provider_error"

            # Verify spatial snapping & endpoint ordering against requested waypoints.
            if (
                _haversine_distance_meters(chain[idx], seg_coords[0]) > ORS_SNAP_TOLERANCE_METERS
                or _haversine_distance_meters(chain[idx + 1], seg_coords[-1]) > ORS_SNAP_TOLERANCE_METERS
            ):
                return None, "provider_error"

            direct_m = _haversine_distance_meters(chain[idx], chain[idx + 1])
            if direct_m > 50 and (dist < direct_m * 0.5 or dur <= 0):
                return None, "provider_error"

            out.append(RouteSegmentResponse(
                status="walking",
                coordinates=seg_coords,
                duration_minutes=max(1, int(round(dur / 60.0))),
                distance_meters=int(round(dist)),
                provider="openrouteservice",
            ))
        return out, "ok"
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None, "route_not_found"
        if exc.code in (403, 429):
            try:
                # Conservative defaults if provider headers are absent or malformed.
                seconds = 86400 if exc.code == 403 else 60
                retry_after = (exc.headers or {}).get("Retry-After", "")
                if retry_after.isdigit():
                    seconds = max(seconds, int(retry_after))
                block_ors_calls(seconds)
            except Exception:
                logging.getLogger("uvicorn.error").warning("ORS throttle persistence unavailable.")
            return None, "provider_rate_limited"
        return None, "provider_error"
    except Exception:
        return None, "provider_error"
    finally:
        budget.release()


_BUDGET_STOP_REASONS = frozenset({
    "daily_budget_exhausted",
    "provider_rate_limited",
    "provider_busy",
    "budget_unavailable",
})


def compute_pedestrian_route(
    waypoints: list[RouteCoord],
    *,
    verified_flags: Optional[list[bool]] = None,
) -> RouteResponse:
    """Compute pedestrian segments enforcing server-verified public provenance, cache, ORS & fallback."""
    if len(waypoints) < 2:
        return RouteResponse(
            segments=[],
            summary=_summarize_route_segments([]),
            provider="none",
            reason="ok",
            attribution=None,
        )

    seg_count = len(waypoints) - 1
    results: list[Optional[RouteSegmentResponse]] = [None] * seg_count
    ors_state = _ors_status()

    # When ORS is disabled or unconfigured, never serve stale ORS results from cache.
    if ors_state != "enabled":
        final_segments = [_build_straight_line_segment(waypoints[i], waypoints[i + 1]) for i in range(seg_count)]
        summary = _summarize_route_segments(final_segments)
        logging.getLogger("uvicorn.error").info(
            "bars.route segments=%d cache_hits=0 walking=0 estimated=%d unavailable=%d provider=haversine reason=%s",
            seg_count,
            summary.straight_line_count,
            summary.unavailable_count,
            ors_state,
        )
        return RouteResponse(
            segments=final_segments,
            summary=summary,
            provider="haversine" if summary.straight_line_count > 0 else "none",
            reason=ors_state,
            attribution=None,
        )

    verified = _verified_public_coordinates(waypoints)
    flags = [
        _valid_coord(w) and _public_venue_key(w.latitude, w.longitude) in verified
        and (verified_flags is None or verified_flags[i])
        for i, w in enumerate(waypoints)
    ]
    # Only coordinates obtained from durable source evidence may reach the provider/cache.
    waypoints = [
        RouteCoord(latitude=float(_public_venue_key(w.latitude, w.longitude)[0]),
                   longitude=float(_public_venue_key(w.latitude, w.longitude)[1])) if flags[i] else w
        for i, w in enumerate(waypoints)
    ]
    missing_indices: list[int] = []
    cache_hits = 0
    unverified_segments = 0

    for i in range(seg_count):
        a, b = waypoints[i], waypoints[i + 1]
        if not _valid_coord(a) or not _valid_coord(b):
            results[i] = RouteSegmentResponse(
                status="unavailable",
                coordinates=[],
                duration_minutes=None,
                distance_meters=None,
                provider="none",
            )
            continue
        # Strictly forbid reading/writing ROUTE_SEGMENT_CACHE or calling ORS for any unverified coordinate.
        if not (flags[i] and flags[i + 1]):
            results[i] = _build_straight_line_segment(a, b)
            unverified_segments += 1
            continue
        key = _route_segment_cache_key(a, b)
        cached = ROUTE_SEGMENT_CACHE.get(key)
        if cached is not None:
            results[i] = cached
            cache_hits += 1
        else:
            missing_indices.append(i)

    reason = "ok"
    if missing_indices:
        # Group contiguous verified missing segments into minimal ORS batch requests.
        runs: list[list[int]] = [[missing_indices[0]]]
        for idx in missing_indices[1:]:
            if idx == runs[-1][-1] + 1:
                runs[-1].append(idx)
            else:
                runs.append([idx])

        recovery_calls = 0
        stop_all = False
        deadline = time.monotonic() + ROUTE_REQUEST_DEADLINE_SECONDS

        def resolve_run(run: list[int], is_recovery: bool = False) -> None:
            nonlocal reason, recovery_calls, stop_all
            if stop_all or not run:
                return
            # Reserve enough time for the bounded database reservation and provider call.
            if deadline - time.monotonic() < PROVIDER_BUDGETS["openrouteservice"].timeout_seconds + 3:
                reason = "request_deadline"
                stop_all = True
                return
            if is_recovery:
                if recovery_calls >= MAX_CHAIN_RECOVERY_CALLS:
                    return
                recovery_calls += 1
            chain = [waypoints[run[0]]] + [waypoints[idx + 1] for idx in run]
            fetched, run_reason = _fetch_ors_chain(chain)
            if fetched is not None and len(fetched) == len(run):
                for idx, seg in zip(run, fetched):
                    results[idx] = seg
                    ROUTE_SEGMENT_CACHE.set(_route_segment_cache_key(waypoints[idx], waypoints[idx + 1]), seg)
                return

            reason = run_reason
            if run_reason in _BUDGET_STOP_REASONS:
                stop_all = True
                return
            if len(run) == 1:
                if run_reason == "route_not_found":
                    results[run[0]] = RouteSegmentResponse(
                        status="unavailable",
                        coordinates=[],
                        duration_minutes=None,
                        distance_meters=None,
                        provider="none",
                    )
                return
            # Binary split recovery (bounded by MAX_CHAIN_RECOVERY_CALLS) so one bad segment
            # does not condemn the remaining routable segments in the chain.
            if run_reason in ("route_not_found", "provider_error"):
                mid = len(run) // 2
                resolve_run(run[:mid], is_recovery=True)
                if not stop_all:
                    resolve_run(run[mid:], is_recovery=True)

        for run in runs:
            resolve_run(run)
            if stop_all:
                break

    if unverified_segments > 0 and reason == "ok":
        reason = "unverified_waypoints" if unverified_segments == seg_count else "partial_unverified"

    final_segments: list[RouteSegmentResponse] = []
    for i in range(seg_count):
        seg = results[i]
        if seg is None:
            seg = _build_straight_line_segment(waypoints[i], waypoints[i + 1])
        final_segments.append(seg)

    summary = _summarize_route_segments(final_segments)
    has_walking = summary.walking_count > 0
    has_estimated = summary.straight_line_count > 0
    if has_walking and has_estimated:
        provider = "mixed"
    elif has_walking:
        provider = "openrouteservice"
    elif has_estimated:
        provider = "haversine"
    else:
        provider = "none"

    logging.getLogger("uvicorn.error").info(
        "bars.route segments=%d cache_hits=%d unverified=%d walking=%d estimated=%d unavailable=%d provider=%s reason=%s",
        seg_count,
        cache_hits,
        unverified_segments,
        summary.walking_count,
        summary.straight_line_count,
        summary.unavailable_count,
        provider,
        reason,
    )

    return RouteResponse(
        segments=final_segments,
        summary=summary,
        provider=provider,
        reason=reason,
        attribution=OPENROUTESERVICE_ATTRIBUTION if has_walking else None,
    )


def _resolve_barathon_route_points(
    barathon_id: int,
    stop_ids: Optional[list[int]],
    db: Session,
    current_user: User,
) -> tuple[list[RouteCoord], list[bool]]:
    barathon = db.get(Barathon, barathon_id)
    if barathon is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Barathon introuvable.")
    if barathon.created_by_user_id != current_user.id:
        is_participant = db.scalar(
            select(BarathonParticipant.id).where(
                BarathonParticipant.barathon_id == barathon_id,
                BarathonParticipant.user_id == current_user.id,
            )
        )
        if is_participant is None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Accès refusé à ce barathon.")

    stops = list(
        db.scalars(
            select(BarathonStop)
            .where(BarathonStop.barathon_id == barathon_id)
            .order_by(BarathonStop.stop_order)
        )
    )
    if stop_ids is not None:
        by_id = {s.id: s for s in stops}
        ordered: list[BarathonStop] = []
        for sid in stop_ids:
            stop = by_id.get(sid)
            if stop is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Étape introuvable.")
            ordered.append(stop)
        stops = ordered

    if len(stops) > MAX_ROUTE_WAYPOINTS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Maximum {MAX_ROUTE_WAYPOINTS} étapes autorisées par calcul d'itinéraire.",
        )

    coords: list[RouteCoord] = []
    verified: list[bool] = []
    for stop in stops:
        rc = RouteCoord(latitude=float(stop.latitude), longitude=float(stop.longitude))
        coords.append(rc)
        verified.append(stop.stop_type in PUBLIC_ROUTE_STOP_TYPES)
    return coords, verified


@router.post("/route", response_model=RouteResponse)
def get_pedestrian_route(
    payload: RouteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Mutualized pedestrian routing endpoint for web and mobile clients.

    Enforces server-verified public venue provenance before any cache access or ORS request.
    API key stays strictly server-side.
    """
    if payload.barathon_id is not None:
        coords, verified = _resolve_barathon_route_points(payload.barathon_id, payload.stop_ids, db, current_user)
        if payload.waypoints and (
            len(payload.waypoints) != len(coords) or any(
                not _valid_coord(point) or _public_venue_key(point.latitude, point.longitude)
                != _public_venue_key(coord.latitude, coord.longitude)
                for point, coord in zip(payload.waypoints, coords)
            )
        ):
            raise HTTPException(409, "Le parcours a changé.")
        return compute_pedestrian_route(coords, verified_flags=verified)

    if len(payload.waypoints) > MAX_ROUTE_WAYPOINTS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Maximum {MAX_ROUTE_WAYPOINTS} étapes autorisées par calcul d'itinéraire.",
        )
    return compute_pedestrian_route(payload.waypoints, verified_flags=[
        point.stop_type is None or point.stop_type in PUBLIC_ROUTE_STOP_TYPES for point in payload.waypoints
    ])

