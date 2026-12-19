"""Offline supplier replay: public Tito Mojito Merly, never a user GPS trace."""
import json
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs

import pytest
from app.api.routes import bars

FIXTURES = Path(__file__).resolve().parents[2] / 'docs/places-008'
CENTER = (43.6100825, 1.4429057)
NORMAL = json.loads((FIXTURES / 'tito-merly-overpass.json').read_text())
PHOTON = json.loads((FIXTURES / 'tito-merly-photon.json').read_text())
PARTIAL = {'elements': NORMAL['elements'][:3], 'remark': 'runtime error: Query timed out'}


@pytest.fixture(autouse=True)
def isolated(monkeypatch, db_session):
    monkeypatch.setenv('ENVIRONMENT', 'production')
    monkeypatch.setenv('PLACE_SEARCH_PROVIDER', 'photon')
    monkeypatch.setenv('WALKING_ROUTING_ENABLED', 'true')
    bars.NEARBY_CACHE.clear()
    bars._reset_all_provider_budgets()
    yield
    bars.NEARBY_CACHE.clear()
    bars._reset_all_provider_budgets()


def nearby(client, headers, coord_source=None):
    params = {'lat': CENTER[0], 'lon': CENTER[1],
              'max_travel_time_minutes': 12, 'filter_key': 'bar'}
    if coord_source is not None:
        params['coord_source'] = coord_source
    return client.get('/bars/nearby', params=params, headers=headers)


@patch.object(bars, '_http_get_json', return_value=NORMAL)
def test_tito_full_chain_counts_and_compatible_list(http, client, user_auth_headers, caplog):
    with caplog.at_level('INFO', logger='uvicorn.error'):
        response = nearby(client, user_auth_headers, coord_source='city')
    assert response.status_code == 200
    assert isinstance(response.json(), list)
    assert len(response.json()) == 50
    assert response.json()[0]['name'] == 'Tito Mojito'
    assert response.headers['X-Places-Provider'] == 'overpass'
    assert response.headers['X-Places-Raw-Count'] == '673'
    assert response.headers['X-Places-Filtered-Count'] == '116'
    assert response.headers['X-Places-Returned-Count'] == '50'
    assert response.headers['X-Places-Limited'] == 'false'
    assert http.call_count == 1
    query = parse_qs(http.call_args.kwargs['data_encoded'].decode())['data'][0]
    assert 'out center;' in query and 'out center 50' not in query
    assert '(around:960,43.6100825,1.4429057)' in query
    assert len(bars.NEARBY_CACHE) == 0  # Client provenance alone does not establish a public city.
    diagnostic = '\n'.join(r.message for r in caplog.records if r.message.startswith('places.'))
    for forbidden in ['43.6100825', '1.4429057', 'Tito', 'Bearer', 'testuser']:
        assert forbidden not in diagnostic
    assert 'raw=673 filtered=116 returned=50' in diagnostic


@patch.object(bars, '_http_get_json', return_value={'elements': []})
def test_empty_complete_inventory_does_not_trigger_fallback(http, client, user_auth_headers):
    response = nearby(client, user_auth_headers)
    assert response.json() == []
    assert response.headers['X-Places-Limited'] == 'false'
    assert response.headers['X-Places-Provider'] == 'overpass'
    assert http.call_count == 1


@patch.object(bars, '_http_get_json', side_effect=[PARTIAL, NORMAL])
def test_partial_primary_is_discarded_complete_backup_wins(http):
    result = bars.search_overpass_nearby(*CENTER, 960, filter_key='bar')
    assert len(result) == 117
    assert result.raw_count == 673 and not result.limited
    assert http.call_count == 2
    assert 'overpass.openstreetmap.fr' in http.call_args_list[0].args[0]
    assert 'overpass-api.de' in http.call_args_list[1].args[0]


@pytest.mark.parametrize('primary,secondary,reason', [
    (PARTIAL, PARTIAL, 'overpass_partial'),
    (TimeoutError('secret-provider-detail'), TimeoutError(), 'overpass_unavailable'),
    ({'invalid': 'format'}, {'elements': None}, 'overpass_unavailable'),
])
def test_fallback_photon_is_flagged_and_geofiltered(primary, secondary, reason, client, user_auth_headers, caplog):
    with patch.object(bars, '_http_get_json', side_effect=[primary, secondary, PHOTON]) as http:
        with caplog.at_level('INFO', logger='uvicorn.error'):
            response = nearby(client, user_auth_headers)
    assert response.status_code == 200
    assert len(response.json()) == 3
    assert response.headers['X-Places-Provider'] == 'photon'
    assert response.headers['X-Places-Raw-Count'] == '15'
    assert response.headers['X-Places-Filtered-Count'] == '3'
    assert response.headers['X-Places-Limited'] == 'true'
    assert response.headers['X-Places-Reason'] == reason
    assert http.call_count == 3
    assert all(0 < c.kwargs['timeout'] <= 6 for c in http.call_args_list)
    assert http.call_args_list[0].kwargs['timeout'] > 3  # Primary mirror allows queries taking > 3s
    assert 'secret-provider-detail' not in caplog.text
    assert len(bars.NEARBY_CACHE) == 0


@patch.object(bars, '_http_get_json', side_effect=TimeoutError('secret-provider-detail'))
def test_all_providers_fail_returns_limited_not_empty_complete(http, client, user_auth_headers):
    response = nearby(client, user_auth_headers)
    assert response.json() == []
    assert response.headers['X-Places-Provider'] == 'none'
    assert response.headers['X-Places-Limited'] == 'true'
    assert response.headers['X-Places-Reason'] == 'providers_unavailable'
    assert http.call_count == 3


def test_expired_budget_never_starts_extra_supplier_calls():
    with patch.object(bars.time, 'monotonic', side_effect=[0, 0, 10, 10]), \
         patch.object(bars, '_http_get_json', side_effect=TimeoutError()) as http:
        result = bars.search_overpass_nearby(*CENTER, 960, filter_key='bar')
    assert http.call_count == 1
    assert result == [] and result.limited and result.provider == 'none'


def test_invalid_elements_cannot_leak_partial_parser_results():
    invalid = {'elements': [NORMAL['elements'][0], None]}
    with patch.object(bars, '_http_get_json', side_effect=[invalid, PHOTON]) as http:
        result = bars.search_overpass_nearby(*CENTER, 960, filter_key='bar')
    assert http.call_count == 2
    assert result.provider == 'photon' and result.limited
    assert result.reason == 'overpass_invalid'


def test_hotfix_011_primary_timeout_allows_queries_longer_than_three_seconds(client, user_auth_headers):
    """HOTFIX-011: Overpass queries taking >3s must not be killed by a 3s socket timeout."""
    with patch.object(bars, '_http_get_json', return_value=NORMAL) as http:
        response = nearby(client, user_auth_headers)
    assert response.status_code == 200
    assert response.headers['X-Places-Provider'] == 'overpass'
    assert response.headers['X-Places-Returned-Count'] == '50'
    assert response.headers['X-Places-Limited'] == 'false'
    primary_timeout = http.call_args_list[0].kwargs['timeout']
    assert primary_timeout >= 5.0, f"Primary timeout {primary_timeout} should be >= 5.0s to allow realistic Overpass queries"
    query = parse_qs(http.call_args_list[0].kwargs['data_encoded'].decode())['data'][0]
    assert '[timeout:6];' in query, "Overpass QL timeout must be at least 6s"


def test_hotfix_011_retry_recovers_to_full_inventory(client, user_auth_headers):
    """HOTFIX-011: A failed request falls back to Photon (3 bars, limited=True, uncached),
    and a subsequent retry when Overpass responds successfully recovers 50 bars (limited=false)."""
    # Attempt 1: Overpass mirrors fail -> falls back to Photon (3 bars)
    with patch.object(bars, '_http_get_json', side_effect=[TimeoutError(), TimeoutError(), PHOTON]):
        resp1 = nearby(client, user_auth_headers)
    assert resp1.status_code == 200
    assert len(resp1.json()) == 3
    assert resp1.headers['X-Places-Provider'] == 'photon'
    assert resp1.headers['X-Places-Limited'] == 'true'
    # Uncached: memory cache must not store limited result
    assert len(bars.NEARBY_CACHE) == 0

    # Attempt 2 (user presses 'Relancer'): Overpass succeeds -> full 50 bars returned
    with patch.object(bars, '_http_get_json', return_value=NORMAL):
        resp2 = nearby(client, user_auth_headers)
    assert resp2.status_code == 200
    assert len(resp2.json()) == 50
    assert resp2.headers['X-Places-Provider'] == 'overpass'
    assert resp2.headers['X-Places-Limited'] == 'false'


def test_hotfix_013_targeted_bar_query_structure(client, user_auth_headers):
    """HOTFIX-013 / HOTFIX-013B: When filter_key == 'bar', the query must cover 100% of the
    criteria accepted by the parser's is_bar logic:
    - Dedicated bars/pubs/biergartens/taphouses/nightclubs
    - Explicit bar=yes on any venue
    - brewery=yes / brewery=microbrewery on restaurants/cafes/fast_foods
    - drink:beer=yes on restaurants/cafes/fast_foods
    - drink:alcohol=yes on restaurants/cafes/fast_foods
    while avoiding the bloated query that queries all non-drinking food venues."""
    with patch.object(bars, '_http_get_json', return_value=NORMAL) as http:
        response = nearby(client, user_auth_headers)
    assert response.status_code == 200
    query = parse_qs(http.call_args_list[0].kwargs['data_encoded'].decode())['data'][0]
    # Primary bar amenities
    assert 'pub|bar|biergarten|taphouse|nightclub' in query
    # Explicit bar=yes
    assert 'bar"="yes' in query
    # Breweries on food venues
    assert 'brewery"~"^(yes|microbrewery)$' in query
    # Drink tags on food venues (including fast_food)
    assert 'drink:beer"="yes' in query
    assert 'drink:alcohol"="yes' in query
    assert 'restaurant|cafe|fast_food' in query
    # Generic food_court without alcohol tags is NOT queried
    assert 'food_court' not in query


def test_hotfix_013_deterministic_overpass_query_builder():
    """HOTFIX-013B: Deterministically verify the Overpass query string generated for each filter_key."""
    with patch.object(bars, '_http_get_json', return_value={'elements': []}) as http:
        bars.search_overpass_nearby(43.6, 1.44, 960, filter_key='bar')
    query_bar = parse_qs(http.call_args.kwargs['data_encoded'].decode())['data'][0]
    assert 'out center;' in query_bar
    assert '[timeout:6];' in query_bar
    assert 'amenity"~"^(pub|bar|biergarten|taphouse|nightclub)$' in query_bar
    assert 'bar"="yes' in query_bar
    assert 'brewery"~"^(yes|microbrewery)$' in query_bar
    assert 'drink:beer"="yes' in query_bar
    assert 'drink:alcohol"="yes' in query_bar

    with patch.object(bars, '_http_get_json', return_value={'elements': []}) as http:
        bars.search_overpass_nearby(43.6, 1.44, 960, filter_key='food')
    query_food = parse_qs(http.call_args.kwargs['data_encoded'].decode())['data'][0]
    assert 'restaurant|cafe|fast_food|food_court' in query_food
    assert 'nightclub' not in query_food


def test_hotfix_013_food_filter_query_and_stop_type(client, user_auth_headers):
    """HOTFIX-013: When filter_key == 'food', the query targets restaurant/cafe/fast_food/food_court
    and results are properly categorized as food."""
    food_elements = {
        'elements': [
            {'type': 'node', 'id': 101, 'lat': CENTER[0] + 0.001, 'lon': CENTER[1] + 0.001,
             'tags': {'name': 'Chez Pierre', 'amenity': 'restaurant'}},
            {'type': 'node', 'id': 102, 'lat': CENTER[0] + 0.002, 'lon': CENTER[1] + 0.002,
             'tags': {'name': 'Le Bistro', 'amenity': 'cafe'}},
        ]
    }
    with patch.object(bars, '_http_get_json', return_value=food_elements) as http:
        response = client.get('/bars/nearby', params={
            'lat': CENTER[0], 'lon': CENTER[1],
            'max_travel_time_minutes': 12, 'filter_key': 'food'
        }, headers=user_auth_headers)
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 2
    assert all(item['stop_type'] == 'food' for item in data)
    query = parse_qs(http.call_args_list[0].kwargs['data_encoded'].decode())['data'][0]
    assert 'restaurant|cafe|fast_food|food_court' in query
    assert 'nightclub' not in query


def test_hotfix_013_genuine_fifty_cap_and_deduplication(client, user_auth_headers):
    """HOTFIX-013B / HOTFIX-013C: Genuine test of the 50-establishment cap with 65 distinct establishments
    provided in deliberately reversed/unsorted distance order, plus coincident duplicates.
    Verifies that:
    1. Deduplication merges coincident representations.
    2. Geographic distance sorting is strictly applied (closest 50 selected in increasing order).
    3. The 50 cap is enforced without data truncation."""
    # 65 distinct bars placed at increasing latitudes (each ~11 meters apart, well within 960m radius)
    # Provided in deliberately REVERSED order (Rank 64 down to 00) so input is NOT pre-sorted.
    elements = []
    for i in reversed(range(65)):
        elements.append({
            'type': 'node',
            'id': 1000 + i,
            'lat': CENTER[0] + (i * 0.0001),
            'lon': CENTER[1],
            'tags': {
                'name': f'Bar Rank {i:02d}',
                'amenity': 'bar' if i % 2 == 0 else 'pub',
            }
        })
    # Add a coincident duplicate for Rank 00 (same name and position) placed at the end
    elements.append({
        'type': 'node',
        'id': 9999,
        'lat': CENTER[0],
        'lon': CENTER[1],
        'tags': {
            'name': 'Bar Rank 00',
            'amenity': 'bar',
        }
    })

    with patch.object(bars, '_http_get_json', return_value={'elements': elements}):
        response = nearby(client, user_auth_headers)

    assert response.status_code == 200
    data = response.json()
    # 1. Returned array is strictly capped at 50
    assert len(data) == 50
    assert response.headers['X-Places-Returned-Count'] == '50'
    # 2. Raw count reflects all 66 items received from Overpass
    assert response.headers['X-Places-Raw-Count'] == '66'
    # 3. Filtered count reflects the 65 distinct establishments after deduplication
    assert response.headers['X-Places-Filtered-Count'] == '65'
    assert response.headers['X-Places-Limited'] == 'false'
    assert response.headers['X-Places-Provider'] == 'overpass'

    # 4. Returned items are strictly the 50 closest in sorted order by increasing distance (Ranks 00 to 49)
    returned_names = [item['name'] for item in data]
    for i in range(50):
        assert returned_names[i] == f'Bar Rank {i:02d}'
    # Ranks 50 to 64 were cut off by the 50 cap
    for i in range(50, 65):
        assert f'Bar Rank {i:02d}' not in returned_names





