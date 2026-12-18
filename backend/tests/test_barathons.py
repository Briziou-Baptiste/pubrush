import pytest
from datetime import datetime, timedelta

def test_create_barathon_success(client, user_auth_headers, test_user_2):
    payload = {
        "name": "Super Barathon",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(days=1, hours=4)).isoformat(),
        "travel_time_between_bars_minutes": 15,
        "max_time_in_bar_minutes": 60,
        "participant_user_ids": [test_user_2.id],
        "stops": [
            {
                "name": "Bar 1",
                "stop_type": "bar",
                "latitude": 48.8566,
                "longitude": 2.3522,
                "stop_order": 1
            },
            {
                "name": "Bar 2",
                "stop_type": "food",
                "latitude": 48.8568,
                "longitude": 2.3524,
                "stop_order": 2
            }
        ]
    }
    response = client.post("/barathons", json=payload, headers=user_auth_headers)
    assert response.status_code == 201
    data = response.json()
    assert data["name"] == "Super Barathon"
    assert len(data["stops"]) == 2
    assert len(data["participants"]) == 2 # Creator + test_user_2
    upcoming = client.get("/barathons/my/upcoming", headers=user_auth_headers)
    assert upcoming.status_code == 200
    assert any(item["id"] == data["id"] and item["name"] == data["name"] for item in upcoming.json())

def test_create_barathon_duplicate_stop_order(client, user_auth_headers):
    payload = {
        "name": "Super Barathon",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(days=1, hours=4)).isoformat(),
        "travel_time_between_bars_minutes": 15,
        "max_time_in_bar_minutes": 60,
        "participant_user_ids": [],
        "stops": [
            {
                "name": "Bar 1",
                "stop_type": "bar",
                "latitude": 48.8566,
                "longitude": 2.3522,
                "stop_order": 1
            },
            {
                "name": "Bar 2",
                "stop_type": "food",
                "latitude": 48.8568,
                "longitude": 2.3524,
                "stop_order": 1 # Duplicated!
            }
        ]
    }
    response = client.post("/barathons", json=payload, headers=user_auth_headers)
    assert response.status_code == 400
    assert "stop_order" in response.json()["detail"]

def test_create_barathon_invalid_dates(client, user_auth_headers):
    payload = {
        "name": "Super Barathon",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(hours=12)).isoformat(), # End before start!
        "travel_time_between_bars_minutes": 15,
        "max_time_in_bar_minutes": 60,
        "participant_user_ids": [],
        "stops": []
    }
    response = client.post("/barathons", json=payload, headers=user_auth_headers)
    assert response.status_code == 400
    assert "date de fin" in response.json()["detail"]

def test_create_barathon_missing_user(client, user_auth_headers):
    payload = {
        "name": "Super Barathon",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(days=1, hours=4)).isoformat(),
        "travel_time_between_bars_minutes": 15,
        "max_time_in_bar_minutes": 60,
        "participant_user_ids": [99999], # Non-existent user
        "stops": []
    }
    response = client.post("/barathons", json=payload, headers=user_auth_headers)
    assert response.status_code == 400
    assert "Utilisateurs introuvables" in response.json()["detail"]

def test_get_barathon_details_and_permissions(client, user_auth_headers, user_2_auth_headers, test_user_2):
    # 1. Create a barathon where test_user is the creator
    payload = {
        "name": "Excluding Barathon",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(days=1, hours=4)).isoformat(),
        "travel_time_between_bars_minutes": 10,
        "max_time_in_bar_minutes": 30,
        "participant_user_ids": [],
        "stops": []
    }
    response = client.post("/barathons", json=payload, headers=user_auth_headers)
    barathon_id = response.json()["id"]

    # 2. Creator fetches details successfully
    response = client.get(f"/barathons/{barathon_id}", headers=user_auth_headers)
    assert response.status_code == 200
    assert response.json()["name"] == "Excluding Barathon"

    # 3. Third-party user (user 2) gets 403 Forbidden
    response = client.get(f"/barathons/{barathon_id}", headers=user_2_auth_headers)
    assert response.status_code == 403
    assert response.json()["detail"] == "Accès interdit"

    # 4. Creator adds User 2
    add_payload = {"participant_user_ids": [test_user_2.id]}
    response = client.post(f"/barathons/{barathon_id}/participants", json=add_payload, headers=user_auth_headers)
    assert response.status_code == 200

    # 5. User 2 can now access it successfully
    response = client.get(f"/barathons/{barathon_id}", headers=user_2_auth_headers)
    assert response.status_code == 200

def test_start_and_finish_barathon(client, user_auth_headers, user_2_auth_headers, test_user_2):
    # 1. Create barathon
    payload = {
        "name": "Live Barathon",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(days=1, hours=4)).isoformat(),
        "travel_time_between_bars_minutes": 10,
        "max_time_in_bar_minutes": 30,
        "participant_user_ids": [test_user_2.id],
        "stops": [
            {
                "name": "Bar 1",
                "stop_type": "bar",
                "latitude": 48.8566,
                "longitude": 2.3522,
                "stop_order": 1
            }
        ]
    }
    create_res = client.post("/barathons", json=payload, headers=user_auth_headers)
    barathon = create_res.json()
    barathon_id = barathon["id"]
    stop_id = barathon["stops"][0]["id"]

    # 2. Simple participant tries to start the barathon -> gets 403
    response = client.post(f"/barathons/{barathon_id}/start", headers=user_2_auth_headers)
    assert response.status_code == 403
    assert "Seul le créateur peut démarrer" in response.json()["detail"]

    # 3. Creator starts the barathon -> 200 OK
    response = client.post(f"/barathons/{barathon_id}/start", headers=user_auth_headers)
    assert response.status_code == 200
    assert response.json()["status"] == "started"
    assert response.json()["has_started"] is True

    # 4. Retrieve active barathon
    response = client.get("/barathons/my/active", headers=user_auth_headers)
    assert response.status_code == 200
    assert response.json() is not None
    assert response.json()["id"] == barathon_id

    # 5. Complete a stop
    response = client.post(f"/barathons/{barathon_id}/stops/{stop_id}/complete", headers=user_2_auth_headers)
    assert response.status_code == 200
    assert response.json()["success"] is True
    assert response.json()["is_completed"] is True

    # 6. Finish the barathon
    response = client.post(f"/barathons/{barathon_id}/finish", headers=user_auth_headers)
    assert response.status_code == 200
    assert response.json()["status"] == "completed"

    # 7. Active barathon is now None
    response = client.get("/barathons/my/active", headers=user_auth_headers)
    assert response.status_code == 200
    assert response.json() is None

def test_assign_roles_and_start(client, user_auth_headers, test_user, test_user_2, test_roles):
    # 1. Create barathon with 2 participants
    payload = {
        "name": "Roleplay Barathon",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(days=1, hours=4)).isoformat(),
        "travel_time_between_bars_minutes": 10,
        "max_time_in_bar_minutes": 30,
        "participant_user_ids": [test_user_2.id],
        "stops": []
    }
    create_res = client.post("/barathons", json=payload, headers=user_auth_headers)
    barathon_id = create_res.json()["id"]

    # 2. Get start config
    config_res = client.get(f"/barathons/{barathon_id}/start-config", headers=user_auth_headers)
    assert config_res.status_code == 200
    config_data = config_res.json()
    assert len(config_data["participants"]) == 2
    assert len(config_data["roles"]) == 3

    role_1_id = test_roles[0].id
    role_2_id = test_roles[1].id

    # 3. Assign roles and start
    assign_payload = {
        "assignments": [
            {"user_id": test_user.id, "role_id": role_1_id},
            {"user_id": test_user_2.id, "role_id": role_2_id}
        ]
    }
    response = client.post(f"/barathons/{barathon_id}/assign-roles-and-start", json=assign_payload, headers=user_auth_headers)
    assert response.status_code == 200
    assert response.json()["success"] is True

    # 4. Check that roles were correctly assigned
    role_res = client.get(f"/barathons/{barathon_id}/my-role", headers=user_auth_headers)
    assert role_res.status_code == 200
    assert role_res.json()["role"] == test_roles[0].name


def test_remove_participant(client, user_auth_headers, user_2_auth_headers, test_user, test_user_2):
    # 1. Create a barathon with test_user_2
    payload = {
        "name": "Barathon with friends",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(days=1, hours=4)).isoformat(),
        "travel_time_between_bars_minutes": 10,
        "max_time_in_bar_minutes": 30,
        "participant_user_ids": [test_user_2.id],
        "stops": []
    }
    create_res = client.post("/barathons", json=payload, headers=user_auth_headers)
    assert create_res.status_code == 201
    barathon = create_res.json()
    barathon_id = barathon["id"]
    assert len(barathon["participants"]) == 2

    # 2. Third-party (user_2) tries to remove the creator -> gets 403
    res_403 = client.delete(f"/barathons/{barathon_id}/participants/{test_user.id}", headers=user_2_auth_headers)
    assert res_403.status_code == 403

    # 3. Creator tries to remove themselves (the creator) -> gets 400
    res_400 = client.delete(f"/barathons/{barathon_id}/participants/{test_user.id}", headers=user_auth_headers)
    assert res_400.status_code == 400
    assert "Impossible de retirer le créateur" in res_400.json()["detail"]

    # 4. Creator removes test_user_2 -> gets 200
    res_success = client.delete(f"/barathons/{barathon_id}/participants/{test_user_2.id}", headers=user_auth_headers)
    assert res_success.status_code == 200
    updated_barathon = res_success.json()
    assert len(updated_barathon["participants"]) == 1
    assert updated_barathon["participants"][0]["user"]["id"] == test_user.id


def test_advance_next_step_permissions(client, user_auth_headers, user_2_auth_headers, test_user_2):
    # 1. Create and start a barathon
    payload = {
        "name": "Live Step Barathon",
        "start_datetime": (datetime.utcnow() + timedelta(days=1)).isoformat(),
        "end_datetime": (datetime.utcnow() + timedelta(days=1, hours=4)).isoformat(),
        "travel_time_between_bars_minutes": 10,
        "max_time_in_bar_minutes": 30,
        "participant_user_ids": [test_user_2.id],
        "stops": [
            {
                "name": "Bar 1",
                "stop_type": "bar",
                "latitude": 48.8566,
                "longitude": 2.3522,
                "stop_order": 1,
            },
            {
                "name": "Bar 2",
                "stop_type": "bar",
                "latitude": 48.8570,
                "longitude": 2.3530,
                "stop_order": 2,
            },
        ],
    }
    create_res = client.post("/barathons", json=payload, headers=user_auth_headers)
    barathon_id = create_res.json()["id"]

    client.post(f"/barathons/{barathon_id}/start", headers=user_auth_headers)

    # 2. Non-maitre du trajet (test_user_2) tries to advance step -> 403 Forbidden
    advance_res_forbidden = client.post(f"/barathons/{barathon_id}/next-step", headers=user_2_auth_headers)
    assert advance_res_forbidden.status_code == 403
    assert "Seul le créateur ou le Maître du trajet" in advance_res_forbidden.json()["detail"]

    # 3. Creator advances step -> 200 OK
    advance_res_ok = client.post(f"/barathons/{barathon_id}/next-step", headers=user_auth_headers)
    assert advance_res_ok.status_code == 200
    assert advance_res_ok.json()["success"] is True
    assert advance_res_ok.json()["next_stop_index"] == 1



@pytest.mark.parametrize("start,end,expected_status", [
    ("2030-06-15T22:00:00+02:00", "2030-06-15T21:40:00Z", 201),
    ("2030-06-15T20:00:00", "2030-06-15T23:40:00+02:00", 201),
    ("2030-06-15T22:00:00+02:00", "2030-06-15T20:00:00", 400),
])
def test_create_barathon_normalizes_utc(client, user_auth_headers, start, end, expected_status):
    response = client.post("/barathons", headers=user_auth_headers, json={
        "name": "UTC", "start_datetime": start, "end_datetime": end,
        "travel_time_between_bars_minutes": 10, "max_time_in_bar_minutes": 45,
        "participant_user_ids": [], "stops": [],
    })
    assert response.status_code == expected_status
    if expected_status == 201:
        assert response.json()["start_datetime"] == "2030-06-15T20:00:00"
        assert response.json()["end_datetime"] == "2030-06-15T21:40:00"
