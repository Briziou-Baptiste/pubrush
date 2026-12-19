from datetime import datetime, timedelta, timezone
from typing import Optional


def utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, select, func, update
from sqlalchemy.orm import Session, selectinload

from app.db import get_db
from app.models import (
    Barathon,
    BarathonParticipant,
    BarathonParticipantRole,
    BarathonStop,
    Role,
    User,
    BarathonExpense,
    AppUsageLog,
    PhotoSecureGuest,
)
from app.services import admission_service as admissions
from app.services.websocket_service import websocket_service
from app.websocket.registry import ws_manager
from app.api.deps.auth import get_current_user, get_account_management_user
from app.api.deps.barathons import get_barathon_with_access
from app.schemas import (
    ActiveBarathonRead,
    AssignBarathonRolesPayload,
    BarathonCreate,
    BarathonParticipantsUpdate,
    BarathonRead,
    UpdateBarathonStartDatetime,
    MyBarathonBalanceRead,
    ReplaceBarathonStopPayload,
    AddBarathonStopPayload,
    BarathonPreviewByCode,
    JoinGuestPayload,
    JoinGuestResponse,
    StopTimerAction,
)


router = APIRouter(prefix="/barathons", tags=["barathons"])


def ensure_legacy_join_code(db: Session, barathon: Barathon) -> bool:
    if barathon.join_code is not None or barathon.invitation_mode != "open_code":
        return False
    current = admissions.lock_barathon(db, barathon.id)
    if current.join_code is not None or current.invitation_mode != "open_code":
        return False
    current.join_code = admissions.allocate_join_code(db)
    return True


def serialize_barathon_summary(barathon: Barathon, current_user_id: int) -> dict:
    return {
        "id": barathon.id,
        "name": barathon.name,
        "start_datetime": barathon.start_datetime,
        "end_datetime": barathon.end_datetime,
        "has_started": barathon.has_started,
        "status": barathon.status,
        "travel_time_between_bars_minutes": barathon.travel_time_between_bars_minutes,
        "max_time_in_bar_minutes": barathon.max_time_in_bar_minutes,
        "created_by_user_id": barathon.created_by_user_id,
        "started_at": barathon.started_at,
        "ended_at": barathon.ended_at,
        "current_user_role": (
            "creator"
            if barathon.created_by_user_id == current_user_id
            else "participant"
        ),
        "membership_role": (
            "creator" if barathon.created_by_user_id == current_user_id
            else next((p.role for p in barathon.participants if p.user_id == current_user_id), "participant")
        ),
        "invitation_mode": barathon.invitation_mode,
        "invitation_revision": barathon.invitation_revision,
        "join_code": barathon.join_code,
        "participants_count": len(barathon.participants),
        "stops": [
            {
                "id": stop.id,
                "name": stop.name,
                "stop_type": stop.stop_type,
                "latitude": float(stop.latitude),
                "longitude": float(stop.longitude),
                "stop_order": stop.stop_order,
                "is_completed": stop.is_completed,
                "completed_at": stop.completed_at,
            }
            for stop in barathon.stops
        ],
    }


@router.post("", response_model=BarathonRead, status_code=status.HTTP_201_CREATED)
def create_barathon(
    payload: BarathonCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_account_management_user),
):
    existing_orders = [stop.stop_order for stop in payload.stops]
    if len(existing_orders) != len(set(existing_orders)):
        raise HTTPException(
            status_code=400,
            detail="Chaque stop doit avoir un stop_order unique dans le barathon.",
        )

    # Naive historical timestamps already represent UTC; normalize explicit offsets.
    start = payload.start_datetime
    end = payload.end_datetime
    if start.tzinfo is not None:
        start = start.astimezone(timezone.utc).replace(tzinfo=None)
    if end.tzinfo is not None:
        end = end.astimezone(timezone.utc).replace(tzinfo=None)
    if end <= start:
        raise HTTPException(
            status_code=400,
            detail="La date de fin doit être strictement après la date de début.",
        )

    mode = payload.invitation_mode or admissions.default_invitation_mode()
    participant_ids = set(payload.participant_user_ids)
    if mode == "closed" and participant_ids - {current_user.id}:
        raise admissions.error(409, "Une invitation fermée interdit les ajouts directs.", "INVITATION_CLOSED")
    participant_ids.add(current_user.id)

    users = db.scalars(select(User).where(User.id.in_(participant_ids))).all()

    found_user_ids = {user.id for user in users}
    missing_user_ids = participant_ids - found_user_ids
    if missing_user_ids:
        raise HTTPException(
            status_code=400,
            detail=f"Utilisateurs introuvables: {sorted(missing_user_ids)}",
        )

    barathon = Barathon(
        name=payload.name,
        start_datetime=start,
        end_datetime=end,
        has_started=False,
        status="planned",
        travel_time_between_bars_minutes=payload.travel_time_between_bars_minutes,
        max_time_in_bar_minutes=payload.max_time_in_bar_minutes,
        created_by_user_id=current_user.id,
        partner_event_id=payload.partner_event_id,
        join_code=admissions.allocate_join_code(db),
        invitation_mode=mode,
    )

    db.add(barathon)
    db.flush()

    participants_to_add = [
        BarathonParticipant(
            barathon_id=barathon.id,
            user_id=user_id,
            role="creator" if user_id == current_user.id else "participant",
        )
        for user_id in participant_ids
    ]
    db.add_all(participants_to_add)

    stops_to_add = [
        BarathonStop(
            barathon_id=barathon.id,
            name=stop.name,
            stop_type=stop.stop_type,
            latitude=stop.latitude,
            longitude=stop.longitude,
            stop_order=stop.stop_order,
        )
        for stop in payload.stops
    ]
    db.add_all(stops_to_add)

    db.commit()

    created_barathon = db.scalar(
        select(Barathon)
        .options(
            selectinload(Barathon.stops),
            selectinload(Barathon.participants).selectinload(BarathonParticipant.user),
        )
        .where(Barathon.id == barathon.id)
    )

    return created_barathon


@router.get("/my/upcoming")
def get_my_upcoming_barathons(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    query = (
        select(Barathon)
        .options(
            selectinload(Barathon.stops),
            selectinload(Barathon.participants),
        )
        .join(BarathonParticipant, BarathonParticipant.barathon_id == Barathon.id)
        .where(
            BarathonParticipant.user_id == current_user.id,
            Barathon.status == "planned",
        )
        .order_by(Barathon.start_datetime.asc())
    )

    barathons = list(db.scalars(query).unique().all())

    has_new_code = False
    for barathon in sorted(barathons, key=lambda item: item.id):
        if ensure_legacy_join_code(db, barathon):
            has_new_code = True
    if has_new_code:
        db.commit()

    return [serialize_barathon_summary(b, current_user.id) for b in barathons]


@router.get("/my/past")
def get_my_past_barathons(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    past_statuses = ["completed", "stopped", "failed"]

    query = (
        select(Barathon)
        .options(
            selectinload(Barathon.stops),
            selectinload(Barathon.participants),
        )
        .join(BarathonParticipant, BarathonParticipant.barathon_id == Barathon.id)
        .where(
            BarathonParticipant.user_id == current_user.id,
            Barathon.status.in_(past_statuses),
        )
        .order_by(Barathon.start_datetime.desc())
    )

    barathons = list(db.scalars(query).unique().all())

    return [serialize_barathon_summary(b, current_user.id) for b in barathons]


@router.get("/my/active", response_model=Optional[ActiveBarathonRead])
def get_my_active_barathon(
    response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    response.headers["Cache-Control"] = "no-store"
    barathon = db.scalar(
        select(Barathon)
        .options(selectinload(Barathon.stops))
        .join(BarathonParticipant, BarathonParticipant.barathon_id == Barathon.id)
        .where(
            Barathon.status == "started",
            BarathonParticipant.user_id == current_user.id,
        )
        .order_by(Barathon.started_at.desc().nullslast(), Barathon.id.desc())
    )

    if not barathon:
        return None

    if ensure_legacy_join_code(db, barathon):
        db.commit()
        db.refresh(barathon)

    return ActiveBarathonRead.model_validate(barathon).model_copy(update={"can_end": can_end_barathon(barathon, current_user, db)})


@router.get("/my/balances", response_model=list[MyBarathonBalanceRead])
def get_my_barathon_balances(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    query = (
        select(Barathon)
        .options(
            selectinload(Barathon.expenses).selectinload(BarathonExpense.beneficiaries),
        )
        .join(BarathonParticipant, BarathonParticipant.barathon_id == Barathon.id)
        .where(BarathonParticipant.user_id == current_user.id)
    )
    barathons = db.scalars(query).unique().all()

    balances = []
    for b in barathons:
        paid_amount = 0.0
        debt_amount = 0.0

        for exp in b.expenses:
            amount = float(exp.amount)
            if exp.payer_user_id == current_user.id:
                paid_amount += amount

            beneficiaries = [ben.user_id for ben in exp.beneficiaries]
            if current_user.id in beneficiaries:
                num_beneficiaries = len(beneficiaries)
                if num_beneficiaries > 0:
                    debt_amount += amount / num_beneficiaries

        net_balance = round(paid_amount - debt_amount, 2)
        if net_balance != 0:
            balances.append({
                "barathon_id": b.id,
                "barathon_name": b.name,
                "balance": net_balance,
                "status": b.status,
            })

    # Sort by barathon_id descending (most recent first)
    balances.sort(key=lambda x: x["barathon_id"], reverse=True)
    return balances


@router.get("/{barathon_id}", response_model=BarathonRead)
def get_barathon(
    response: Response,
    barathon: Barathon = Depends(get_barathon_with_access),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    response.headers["Cache-Control"] = "no-store"
    if ensure_legacy_join_code(db, barathon):
        db.commit()
        db.refresh(barathon)
    return BarathonRead.model_validate(barathon).model_copy(update={"can_end": can_end_barathon(barathon, current_user, db)})


@router.delete("/{barathon_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_barathon(
    barathon_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)

    if barathon.created_by_user_id != current_user.id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Seul le créateur peut supprimer ce barathon")

    try:
        from app.services.photo_service import PhotoService
        with db.begin_nested():
            PhotoService.revoke_all_barathon_photos(db, barathon_id, commit=False)
    except Exception:
        pass

    cancelled = admissions.cancel_pending(db, barathon_id)
    db.delete(barathon)
    db.commit()
    await ws_manager.close_barathon_connections(barathon_id, code=1000, reason="Barathon deleted")
    await websocket_service.notify_admissions_changed(db, barathon_id, cancelled)

    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{barathon_id}/start-datetime", response_model=BarathonRead)
def update_barathon_start_datetime(
    barathon_id: int,
    payload: UpdateBarathonStartDatetime,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_account_management_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)

    if barathon.created_by_user_id != current_user.id:
        raise HTTPException(
            status_code=403,
            detail="Seul le créateur peut modifier l'heure de ce barathon",
        )

    if barathon.status != "planned":
        raise HTTPException(
            status_code=400,
            detail="Seuls les barathons planifiés peuvent être modifiés",
        )

    start = payload.start_datetime
    if start.tzinfo is not None:
        start = start.astimezone(timezone.utc).replace(tzinfo=None)
    if barathon.end_datetime is not None:
        barathon.end_datetime = start + (barathon.end_datetime - barathon.start_datetime)
    barathon.start_datetime = start
    db.commit()
    db.refresh(barathon)

    return barathon


@router.post("/{barathon_id}/participants", response_model=BarathonRead)
async def add_participants_to_barathon(
    barathon_id: int,
    payload: BarathonParticipantsUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)

    if barathon.created_by_user_id != current_user.id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Accès interdit.")

    existing_user_ids = {participant.user_id for participant in barathon.participants}
    requested_user_ids = set(payload.participant_user_ids)
    missing_to_add = requested_user_ids - existing_user_ids

    if not missing_to_add:
        return barathon

    if barathon.invitation_mode == "closed":
        raise admissions.error(409, "Les invitations sont fermées.", "INVITATION_CLOSED")
    admissions.require_joinable(barathon)
    users = db.scalars(select(User).where(User.id.in_(missing_to_add))).all()

    found_ids = {user.id for user in users}
    if found_ids != missing_to_add:
        raise HTTPException(status_code=400, detail="Certains utilisateurs sont introuvables.")

    changes = []
    for user_id in sorted(missing_to_add):
        member = admissions.add_member(db, barathon.id, user_id)
        request_id = admissions.accept_direct_request(db, member, current_user.id)
        if request_id is not None:
            changes.append((request_id, user_id, None))

    db.commit()
    if changes:
        await websocket_service.notify_admissions_changed(db, barathon_id, changes)
    refresh = {"type": "BARATHON_LIST_REFRESH", "barathon_id": barathon_id}
    for user_id in existing_user_ids | missing_to_add:
        ws_manager.enqueue_to_user(user_id, refresh)

    updated_barathon = db.scalar(
        select(Barathon)
        .options(
            selectinload(Barathon.participants).selectinload(BarathonParticipant.user),
            selectinload(Barathon.stops),
        )
        .where(Barathon.id == barathon.id)
    )

    return updated_barathon


@router.delete("/{barathon_id}/participants/{user_id}", response_model=BarathonRead)
async def remove_participant_from_barathon(
    barathon_id: int,
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)

    if barathon.created_by_user_id != current_user.id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Accès interdit.")

    if user_id == barathon.created_by_user_id:
        raise HTTPException(
            status_code=400, detail="Impossible de retirer le créateur du barathon."
        )

    participant = admissions.find_member(db, barathon_id, user_id)
    if participant is None:
        return barathon

    db.execute(
        delete(BarathonParticipantRole).where(
            BarathonParticipantRole.barathon_id == barathon_id,
            BarathonParticipantRole.user_id == user_id,
        )
    )
    db.execute(
        delete(PhotoSecureGuest).where(
            PhotoSecureGuest.barathon_id == barathon_id,
            PhotoSecureGuest.user_id == user_id,
        )
    )

    try:
        from app.services.photo_service import PhotoService
        with db.begin_nested():
            PhotoService.revoke_participant_photo_access(db, barathon_id, user_id, commit=False)
    except Exception:
        pass

    db.delete(participant)
    db.commit()

    ws_manager.invalidate_barathon_user(barathon_id, user_id)
    ws_manager.enqueue_to_barathon(
        barathon_id,
        {"type": "FRIEND_LOCATION_EXPIRED", "barathon_id": barathon_id, "payload": {"user_id": user_id}},
    )
    ws_manager.enqueue_to_user(user_id, {"type": "BARATHON_ACCESS_CHANGED", "barathon_id": barathon_id})
    ws_manager.enqueue_to_user(user_id, {"type": "BARATHON_LIST_REFRESH", "barathon_id": barathon_id})
    await websocket_service.notify_admissions_changed(db, barathon_id, [])
    for remaining_id in db.scalars(select(BarathonParticipant.user_id).where(
        BarathonParticipant.barathon_id == barathon_id,
    )):
        ws_manager.enqueue_to_user(remaining_id, {"type": "BARATHON_LIST_REFRESH", "barathon_id": barathon_id})

    updated_barathon = db.scalar(
        select(Barathon)
        .options(
            selectinload(Barathon.participants).selectinload(BarathonParticipant.user),
            selectinload(Barathon.stops),
        )
        .where(Barathon.id == barathon_id)
    )

    return updated_barathon


@router.post("/{barathon_id}/start", response_model=BarathonRead)
async def start_barathon(
    barathon_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)

    is_creator = barathon.created_by_user_id == current_user.id
    if not is_creator and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Seul le créateur peut démarrer le barathon.")

    if barathon.status != "planned":
        raise HTTPException(
            status_code=400,
            detail="Seuls les barathons en statut planned peuvent être démarrés.",
        )

    now = utc_now()
    barathon.status = "started"
    barathon.has_started = True
    barathon.started_at = now
    barathon.updated_at = now

    db.commit()

    started_barathon = db.scalar(
        select(Barathon)
        .options(
            selectinload(Barathon.stops),
            selectinload(Barathon.participants).selectinload(BarathonParticipant.user),
        )
        .where(Barathon.id == barathon.id)
    )
    
    if not started_barathon:
        raise HTTPException(status_code=404, detail="Barathon introuvable après démarrage.")

    participant_ids = [participant.user_id for participant in started_barathon.participants]

    await websocket_service.notify_barathon_started(
        barathon_id=started_barathon.id,
        participant_ids=participant_ids,
        started_by_user_id=current_user.id,
        started_at=started_barathon.started_at.isoformat() if started_barathon.started_at else now.isoformat(),
    )
    return started_barathon


@router.get("/{barathon_id}/active-view", response_model=ActiveBarathonRead)
def get_active_barathon_by_id(
    response: Response,
    barathon: Barathon = Depends(get_barathon_with_access),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    response.headers["Cache-Control"] = "no-store"
    if barathon.status != "started":
        raise HTTPException(
            status_code=400,
            detail="Ce barathon n'est pas en cours.",
        )

    if ensure_legacy_join_code(db, barathon):
        db.commit()
        db.refresh(barathon)

    return ActiveBarathonRead.model_validate(barathon).model_copy(update={"can_end": can_end_barathon(barathon, current_user, db)})


@router.post("/{barathon_id}/finish", response_model=BarathonRead)
async def finish_barathon(
    barathon_id: int,
    complete_stop_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = lock_barathon_for_stop_update(db, barathon_id)
    require_member_or_admin(db, barathon, current_user)

    if not can_end_barathon(barathon, current_user, db):
        raise HTTPException(status_code=403, detail="Seul le créateur ou le Maître du trajet peut terminer le barathon.")

    if barathon.status != "started":
        raise HTTPException(
            status_code=400,
            detail="Seuls les barathons started peuvent être terminés.",
        )

    now = utc_now()
    complete_stop_for_terminal_action(barathon, complete_stop_id, now)
    barathon.status = "completed"
    barathon.ended_at = now
    barathon.updated_at = now

    cancelled = admissions.cancel_pending(db, barathon.id)
    try:
        from app.services.photo_service import PhotoService
        with db.begin_nested():
            PhotoService.revoke_all_barathon_photos(db, barathon.id, commit=False)
    except Exception:
        pass

    db.commit()

    finished_barathon = db.scalar(
        select(Barathon)
        .options(
            selectinload(Barathon.stops),
            selectinload(Barathon.participants).selectinload(BarathonParticipant.user),
        )
        .where(Barathon.id == barathon.id)
    )

    participant_user_ids = [p.user_id for p in finished_barathon.participants]
    await websocket_service.notify_barathon_stopped(
        barathon_id=barathon.id,
        participant_ids=participant_user_ids,
        stopped_by_user_id=current_user.id,
        stopped_at=barathon.ended_at.isoformat() if barathon.ended_at else now.isoformat(),
    )
    await ws_manager.close_barathon_connections(barathon.id, code=1000, reason="Barathon completed")
    await websocket_service.notify_admissions_changed(db, barathon.id, cancelled)

    return finished_barathon


@router.get("/{barathon_id}/start-config")
def get_barathon_start_config(
    barathon_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = db.scalar(
        select(Barathon)
        .options(
            selectinload(Barathon.participants).selectinload(BarathonParticipant.user),
        )
        .where(Barathon.id == barathon_id)
    )

    if not barathon:
        raise HTTPException(status_code=404, detail="Barathon introuvable.")

    is_creator = barathon.created_by_user_id == current_user.id
    if not is_creator and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Seul le créateur peut lancer le barathon.")

    if ensure_legacy_join_code(db, barathon):
        db.commit()
        db.refresh(barathon)

    roles = db.scalars(select(Role).order_by(Role.name.asc())).all()

    return {
        "barathon_id": barathon.id,
        "barathon_name": barathon.name,
        "join_code": barathon.join_code,
        "participants": [
            {
                "user_id": participant.user.id,
                "username": participant.user.username,
                "email": participant.user.email,
            }
            for participant in barathon.participants
        ],
        "roles": [
            {
                "id": role.id,
                "name": role.name,
                "description": role.description,
            }
            for role in roles
        ],
    }


@router.post("/{barathon_id}/assign-roles-and-start")
async def assign_roles_and_start_barathon(
    barathon_id: int,
    payload: AssignBarathonRolesPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)

    is_creator = barathon.created_by_user_id == current_user.id
    if not is_creator and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Seul le créateur peut lancer le barathon.")

    if barathon.status != "planned":
        raise HTTPException(status_code=400, detail="Le barathon doit être en statut planned.")

    participant_user_ids = {participant.user_id for participant in barathon.participants}
    participant_count = len(participant_user_ids)

    if len(payload.assignments) != participant_count:
        raise HTTPException(
            status_code=400,
            detail=f"Il faut attribuer exactement {participant_count} rôles.",
        )

    assigned_user_ids = [assignment.user_id for assignment in payload.assignments]
    assigned_role_ids = [assignment.role_id for assignment in payload.assignments]

    if len(set(assigned_user_ids)) != len(assigned_user_ids):
        raise HTTPException(status_code=400, detail="Un utilisateur ne peut avoir qu'un seul rôle.")

    if len(set(assigned_role_ids)) != len(assigned_role_ids):
        raise HTTPException(status_code=400, detail="Un rôle ne peut être attribué qu'une seule fois.")

    if set(assigned_user_ids) != participant_user_ids:
        raise HTTPException(
            status_code=400,
            detail="Tous les participants du barathon doivent recevoir un rôle, et seulement eux.",
        )

    roles = db.scalars(select(Role).where(Role.id.in_(assigned_role_ids))).all()
    found_role_ids = {role.id for role in roles}

    if found_role_ids != set(assigned_role_ids):
        raise HTTPException(status_code=400, detail="Un ou plusieurs rôles sont introuvables.")

    db.execute(
        delete(BarathonParticipantRole).where(BarathonParticipantRole.barathon_id == barathon.id)
    )

    for assignment in payload.assignments:
        db.add(
            BarathonParticipantRole(
                barathon_id=barathon.id,
                user_id=assignment.user_id,
                role_id=assignment.role_id,
            )
        )
    
    now = utc_now()
    if not barathon:
        raise HTTPException(status_code=404, detail="Barathon introuvable après démarrage.")

    barathon.status = "started"
    barathon.has_started = True
    barathon.started_at = now
    barathon.updated_at = now

    db.commit()

    await websocket_service.notify_barathon_started(
        barathon_id=barathon.id,
        participant_ids=participant_user_ids,
        started_by_user_id=current_user.id,
        started_at=barathon.started_at.isoformat() if barathon.started_at else now.isoformat(),
    )

    return {"success": True, "barathon_id": barathon.id}


@router.post("/{barathon_id}/stop")
async def stop_barathon(
    barathon_id: int,
    current_user: User = Depends(get_current_user),
    complete_stop_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    barathon = lock_barathon_for_stop_update(db, barathon_id)
    require_member_or_admin(db, barathon, current_user)
    if not can_end_barathon(barathon, current_user, db):
        raise HTTPException(status_code=403, detail="Seul le créateur ou le Maître du trajet peut arrêter le barathon.")
    if barathon.status != "started":
        raise HTTPException(
            status_code=400,
            detail="Seuls les barathons en cours peuvent être arrêtés.",
        )

    now = utc_now()
    complete_stop_for_terminal_action(barathon, complete_stop_id, now)
    barathon.status = "stopped"
    barathon.ended_at = now
    barathon.updated_at = now

    cancelled = admissions.cancel_pending(db, barathon.id)
    try:
        from app.services.photo_service import PhotoService
        with db.begin_nested():
            PhotoService.revoke_all_barathon_photos(db, barathon.id, commit=False)
    except Exception:
        pass

    db.commit()
    db.refresh(barathon)
    
    if not barathon:
        raise HTTPException(status_code=404, detail="Barathon introuvable après arrêt.")

    participant_user_ids = {participant.user_id for participant in barathon.participants}

    await websocket_service.notify_barathon_stopped(
        barathon_id=barathon.id,
        participant_ids=participant_user_ids,
        stopped_by_user_id=current_user.id,
        stopped_at=barathon.ended_at.isoformat() if barathon.ended_at else now.isoformat(),
    )

    await ws_manager.close_barathon_connections(barathon.id, code=1000, reason="Barathon stopped")
    await websocket_service.notify_admissions_changed(db, barathon.id, cancelled)

    return {
        "id": barathon.id,
        "status": barathon.status,
        "ended_at": barathon.ended_at,
    }


@router.get("/{barathon_id}/roles")
def get_barathon_roles(
    barathon_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    barathon: Barathon = Depends(get_barathon_with_access),
):
    assigned_roles = db.scalars(
        select(BarathonParticipantRole)
        .options(
            selectinload(BarathonParticipantRole.user),
            selectinload(BarathonParticipantRole.role),
        )
        .where(BarathonParticipantRole.barathon_id == barathon.id)
    ).all()

    return [
        {
            "user_id": ar.user.id,
            "username": ar.user.username,
            "role_id": ar.role.id,
            "role_name": ar.role.name,
            "role_description": ar.role.description,
        }
        for ar in assigned_roles
    ]


def check_is_maitre_du_trajet(barathon: Barathon, current_user: User, db: Session) -> bool:
    if barathon.created_by_user_id == current_user.id:
        return True
    has_role = db.scalar(
        select(BarathonParticipantRole)
        .join(Role)
        .where(
            BarathonParticipantRole.barathon_id == barathon.id,
            BarathonParticipantRole.user_id == current_user.id,
            func.lower(Role.name).in_(["maître du trajet", "maitre du trajet", "capitaine"]),
        )
    )
    return has_role is not None


def can_end_barathon(barathon: Barathon, user: User, db: Session) -> bool:
    # Admission and festive roles alone never grant guests collective termination.
    return not user.is_guest and (user.is_admin or check_is_maitre_du_trajet(barathon, user, db))


def complete_stop_for_terminal_action(barathon: Barathon, stop_id: Optional[int], now) -> None:
    """Optional mobile completion, committed atomically with authorized termination."""
    if stop_id is None:
        return
    stop = next((s for s in barathon.stops if s.id == stop_id), None)
    if stop is None:
        raise HTTPException(status_code=404, detail="Étape introuvable.")
    if not stop.is_completed:
        current = next((s for s in sorted(barathon.stops, key=lambda s: s.stop_order) if not s.is_completed), None)
        if current is None or current.id != stop_id:
            raise HTTPException(status_code=409, detail="L’étape en cours a changé.")
        stop.is_completed = True
        stop.completed_at = now


def lock_barathon_for_stop_update(db: Session, barathon_id: int) -> Barathon:
    return admissions.lock_barathon(db, barathon_id)


def require_member_or_admin(db: Session, barathon: Barathon, user: User) -> None:
    if not user.is_admin and not admissions.is_member(db, barathon, user.id):
        raise admissions.error(403, "Accès interdit.")


def can_pilot_stops(db: Session, barathon: Barathon, user: User) -> bool:
    return admissions.is_co_host(db, barathon, user) or check_is_maitre_du_trajet(barathon, user, db)


@router.post("/{barathon_id}/stops/{stop_id}/timer", status_code=204)
async def update_stop_timer(
    stop_id: int,
    payload: StopTimerAction,
    barathon: Barathon = Depends(get_barathon_with_access),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = lock_barathon_for_stop_update(db, barathon.id)
    require_member_or_admin(db, barathon, current_user)
    if payload.action != "start" and not (
        current_user.is_admin or can_pilot_stops(db, barathon, current_user)
    ):
        raise HTTPException(status_code=403, detail="Seul le responsable du trajet peut régler le chrono.")

    stop = barathon.current_stop
    if stop is None or stop.id != stop_id or stop.timer_version != payload.version:
        raise HTTPException(status_code=409, detail="Le chronomètre ou l’étape a changé.")

    now = utc_now()
    duration = stop.timer_duration_seconds or barathon.max_time_in_bar_minutes * 60
    changes = {}
    if payload.action == "start":
        if stop.timer_deadline_at is not None:
            return
        changes["entered_at"] = now
        changes["timer_deadline_at"] = now + timedelta(seconds=duration)
    elif payload.action == "pause":
        if stop.timer_deadline_at is None or stop.timer_deadline_at <= now or stop.timer_paused_at:
            raise HTTPException(status_code=409, detail="Le chronomètre ne peut pas être mis en pause.")
        changes["timer_paused_at"] = now
    elif payload.action == "resume":
        if stop.timer_paused_at is None or stop.timer_deadline_at is None:
            raise HTTPException(status_code=409, detail="Le chronomètre n’est pas en pause.")
        changes["timer_deadline_at"] = stop.timer_deadline_at + max(timedelta(), now - stop.timer_paused_at)
        changes["timer_paused_at"] = None
    else:
        if payload.duration_seconds is None:
            raise HTTPException(status_code=422, detail="Durée du chronomètre requise.")
        if payload.duration_seconds == duration:
            return
        changes["timer_duration_seconds"] = payload.duration_seconds
        if stop.timer_deadline_at is not None:
            changes["timer_deadline_at"] = stop.timer_deadline_at + timedelta(seconds=payload.duration_seconds - duration)

    updated = db.execute(
        update(BarathonStop)
        .where(BarathonStop.id == stop_id, BarathonStop.timer_version == payload.version)
        .values(**changes, timer_version=payload.version + 1)
    )
    if updated.rowcount != 1:
        raise HTTPException(status_code=409, detail="Le chronomètre a changé.")
    db.commit()
    await ws_manager.broadcast_to_barathon(
        barathon.id, {"type": "BARATHON_STOP_TIMER_UPDATED", "barathon_id": barathon.id}
    )


@router.post("/{barathon_id}/stops/{stop_id}/complete")
async def complete_barathon_stop(
    stop_id: int,
    barathon: Barathon = Depends(get_barathon_with_access),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    barathon = lock_barathon_for_stop_update(db, barathon.id)
    require_member_or_admin(db, barathon, current_user)
    if barathon.status != "started":
        raise HTTPException(status_code=400, detail="Le barathon n'est pas en cours.")

    stop = db.scalar(
        select(BarathonStop).where(
            BarathonStop.id == stop_id,
            BarathonStop.barathon_id == barathon.id,
        )
    )

    if not stop:
        raise HTTPException(status_code=404, detail="Étape introuvable.")

    now = utc_now()
    if not stop.is_completed:
        stop.is_completed = True
        stop.completed_at = now
        db.commit()
        db.refresh(stop)

    stops_sorted = sorted(barathon.stops, key=lambda s: s.stop_order)
    current_index = next((idx for idx, s in enumerate(stops_sorted) if s.id == stop.id), 0)
    next_index = current_index + 1
    next_stop = stops_sorted[next_index] if next_index < len(stops_sorted) else None

    participant_ids = [p.user_id for p in barathon.participants]
    await websocket_service.notify_barathon_next_step(
        barathon_id=barathon.id,
        participant_ids=participant_ids,
        completed_stop_id=stop.id,
        next_stop_index=next_index,
        next_stop_id=next_stop.id if next_stop else None,
        advanced_by_user_id=current_user.id,
        timestamp=now.isoformat(),
    )

    return {
        "success": True,
        "stop_id": stop.id,
        "is_completed": stop.is_completed,
        "completed_at": stop.completed_at,
        "next_stop_index": next_index,
        "next_stop_id": next_stop.id if next_stop else None,
    }


@router.post("/{barathon_id}/next-step")
async def advance_barathon_next_step(
    barathon_id: int,
    expected_stop_id: Optional[int] = None,
    barathon: Barathon = Depends(get_barathon_with_access),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = lock_barathon_for_stop_update(db, barathon.id)
    require_member_or_admin(db, barathon, current_user)
    if barathon.status != "started":
        raise HTTPException(status_code=400, detail="Le barathon n'est pas en cours.")

    if not can_pilot_stops(db, barathon, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Seul le créateur ou le Maître du trajet peut faire avancer l'étape.",
        )

    stops_sorted = sorted(barathon.stops, key=lambda s: s.stop_order)
    current_stop = next((s for s in stops_sorted if not s.is_completed), None)
    if expected_stop_id is not None and (current_stop is None or current_stop.id != expected_stop_id):
        raise HTTPException(status_code=409, detail="L’étape en cours a changé.")
    if not current_stop and stops_sorted:
        current_stop = stops_sorted[-1]

    now = utc_now()
    completed_stop_id = None
    if current_stop:
        completed_stop_id = current_stop.id
        if not current_stop.is_completed:
            current_stop.is_completed = True
            current_stop.completed_at = now
            db.commit()
            db.refresh(current_stop)

    current_index = (
        next((idx for idx, s in enumerate(stops_sorted) if s.id == completed_stop_id), 0)
        if completed_stop_id
        else 0
    )
    next_index = current_index + 1
    next_stop = stops_sorted[next_index] if next_index < len(stops_sorted) else None

    participant_ids = [p.user_id for p in barathon.participants]
    await websocket_service.notify_barathon_next_step(
        barathon_id=barathon.id,
        participant_ids=participant_ids,
        completed_stop_id=completed_stop_id or 0,
        next_stop_index=next_index,
        next_stop_id=next_stop.id if next_stop else None,
        advanced_by_user_id=current_user.id,
        timestamp=now.isoformat(),
    )

    return {
        "success": True,
        "completed_stop_id": completed_stop_id,
        "next_stop_index": next_index,
        "next_stop_id": next_stop.id if next_stop else None,
    }


@router.post("/{barathon_id}/stops/{stop_id}/replace", response_model=ActiveBarathonRead)
async def replace_barathon_stop(
    barathon_id: int,
    stop_id: int,
    payload: ReplaceBarathonStopPayload,
    planned_only: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = lock_barathon_for_stop_update(db, barathon_id)
    if not admissions.is_member(db, barathon, current_user.id):
        raise admissions.error(403, "Accès interdit.")

    if not check_is_maitre_du_trajet(barathon, current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Seul le créateur du barathon (Maître du trajet) peut modifier les étapes.",
        )

    if planned_only and barathon.status != "planned":
        raise HTTPException(status_code=409, detail="Le barathon n’est plus planifié.")

    if barathon.status not in ("started", "planned"):
        raise HTTPException(
            status_code=400,
            detail="Seuls les barathons en cours ou planifiés peuvent avoir leurs étapes modifiées.",
        )

    stop = next((s for s in barathon.stops if s.id == stop_id), None)
    if not stop:
        raise HTTPException(status_code=404, detail="Étape introuvable dans ce barathon.")

    if stop.is_completed:
        raise HTTPException(
            status_code=400,
            detail="Impossible de remplacer une étape déjà terminée.",
        )

    old_name = stop.name
    stop.name = payload.name
    stop.latitude = payload.latitude
    stop.longitude = payload.longitude
    stop.stop_type = payload.stop_type
    stop.timer_version += 1
    stop.updated_at = utc_now()

    log = AppUsageLog(
        user_id=current_user.id,
        action=f"replace_stop:{payload.reason}",
    )
    db.add(log)
    db.commit()
    db.refresh(barathon)

    stops_sorted = sorted(barathon.stops, key=lambda x: x.stop_order)
    stops_data = [
        {
            "id": s.id,
            "barathon_id": s.barathon_id,
            "name": s.name,
            "stop_type": s.stop_type,
            "latitude": float(s.latitude),
            "longitude": float(s.longitude),
            "stop_order": s.stop_order,
            "is_completed": s.is_completed,
            "entered_at": s.entered_at.isoformat() if s.entered_at else None,
            "left_at": s.left_at.isoformat() if s.left_at else None,
            "completed_at": s.completed_at.isoformat() if s.completed_at else None,
        }
        for s in stops_sorted
    ]

    participant_ids = [p.user_id for p in barathon.participants]
    now_iso = utc_now().isoformat()

    await websocket_service.notify_barathon_stop_replaced(
        barathon_id=barathon.id,
        participant_ids=participant_ids,
        stop_id=stop.id,
        old_name=old_name,
        new_name=stop.name,
        reason=payload.reason,
        replaced_by_user_id=current_user.id,
        replaced_by_username=current_user.username,
        stops=stops_data,
        timestamp=now_iso,
    )

    return barathon


@router.post("/{barathon_id}/stops/add", response_model=ActiveBarathonRead, status_code=status.HTTP_201_CREATED)
async def add_barathon_stop(
    barathon_id: int,
    payload: AddBarathonStopPayload,
    planned_only: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    barathon = lock_barathon_for_stop_update(db, barathon_id)
    if not admissions.is_member(db, barathon, current_user.id):
        raise admissions.error(403, "Accès interdit.")

    if not check_is_maitre_du_trajet(barathon, current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Seul le créateur du barathon (Maître du trajet) peut ajouter des étapes.",
        )

    if planned_only and barathon.status != "planned":
        raise HTTPException(status_code=409, detail="Le barathon n’est plus planifié.")

    if barathon.status not in ("started", "planned"):
        raise HTTPException(
            status_code=400,
            detail="Impossible d'ajouter une étape à un barathon terminé ou arrêté.",
        )

    if planned_only and len(barathon.stops) >= 50:
        raise HTTPException(status_code=400, detail="Le parcours est limité à 50 étapes.")

    existing_stops = sorted(barathon.stops, key=lambda s: s.stop_order)

    # Determine target stop_order based on requested position
    if payload.position in ("before_current", "after_current") and payload.current_stop_id:
        target_ref = next((s for s in existing_stops if s.id == payload.current_stop_id), None)
        if target_ref:
            if payload.position == "before_current":
                target_order = target_ref.stop_order
            else:
                target_order = target_ref.stop_order + 1
        else:
            target_order = (max([s.stop_order for s in existing_stops] or [0])) + 1
    else:
        # at_end
        target_order = (max([s.stop_order for s in existing_stops] or [0])) + 1

    # Shift existing stops if inserting in the middle to prevent UniqueConstraint collision
    stops_to_shift = sorted(
        [s for s in existing_stops if s.stop_order >= target_order],
        key=lambda s: s.stop_order,
    )
    if stops_to_shift:
        max_order = max(s.stop_order for s in existing_stops)
        # Step 1: Temporarily shift out of range with positive numbers to satisfy chk_barathon_stops_order
        for idx, s in enumerate(stops_to_shift):
            s.stop_order = max_order + 1000 + idx
        db.flush()

        # Step 2: Assign new shifted positive orders
        for idx, s in enumerate(stops_to_shift):
            s.stop_order = target_order + 1 + idx
        db.flush()

    new_stop = BarathonStop(
        barathon_id=barathon.id,
        name=payload.name,
        latitude=payload.latitude,
        longitude=payload.longitude,
        stop_type=payload.stop_type,
        stop_order=target_order,
        is_completed=False,
    )
    current_stop = barathon.current_stop
    if current_stop is not None and target_order < current_stop.stop_order:
        current_stop.timer_version += 1
    db.add(new_stop)
    if planned_only and barathon.end_datetime is not None:
        extra_minutes = barathon.max_time_in_bar_minutes
        if existing_stops:
            extra_minutes += barathon.travel_time_between_bars_minutes
        barathon.end_datetime += timedelta(minutes=extra_minutes)


    log = AppUsageLog(
        user_id=current_user.id,
        action=f"add_stop:{payload.position}",
    )
    db.add(log)
    db.commit()
    db.refresh(barathon)

    stops_sorted = sorted(barathon.stops, key=lambda x: x.stop_order)
    stops_data = [
        {
            "id": s.id,
            "barathon_id": s.barathon_id,
            "name": s.name,
            "stop_type": s.stop_type,
            "latitude": float(s.latitude),
            "longitude": float(s.longitude),
            "stop_order": s.stop_order,
            "is_completed": s.is_completed,
            "entered_at": s.entered_at.isoformat() if s.entered_at else None,
            "left_at": s.left_at.isoformat() if s.left_at else None,
            "completed_at": s.completed_at.isoformat() if s.completed_at else None,
        }
        for s in stops_sorted
    ]

    participant_ids = [p.user_id for p in barathon.participants]
    now_iso = utc_now().isoformat()

    added_stop_dict = {
        "id": new_stop.id,
        "name": new_stop.name,
        "latitude": float(new_stop.latitude),
        "longitude": float(new_stop.longitude),
        "stop_type": new_stop.stop_type,
        "stop_order": new_stop.stop_order,
    }

    await websocket_service.notify_barathon_stop_added(
        barathon_id=barathon.id,
        participant_ids=participant_ids,
        added_stop=added_stop_dict,
        position=payload.position,
        added_by_user_id=current_user.id,
        added_by_username=current_user.username,
        stops=stops_data,
        timestamp=now_iso,
    )

    return barathon


@router.get("/by-code/{code}", response_model=BarathonPreviewByCode)
async def get_barathon_preview_by_code(code: str, request: Request, response: Response, db: Session = Depends(get_db)):
    response.headers.update(admissions.NO_STORE)
    await admissions.invite_lookup_limit(request)
    barathon = admissions.find_by_code(db, code)
    admissions.require_legacy_open(barathon)
    stops_count = select(func.count(BarathonStop.id)).where(BarathonStop.barathon_id == barathon.id)
    participants_count = select(func.count(BarathonParticipant.id)).where(
        BarathonParticipant.barathon_id == barathon.id,
    )
    counts = db.execute(select(stops_count.scalar_subquery(), participants_count.scalar_subquery())).one()
    return BarathonPreviewByCode(
        id=barathon.id,
        name=barathon.name,
        join_code=barathon.join_code,
        status=barathon.status,
        start_datetime=barathon.start_datetime,
        creator_username=barathon.creator.username if barathon.creator else "Organisateur",
        stops_count=counts[0],
        participants_count=counts[1],
    )


@router.post("/join-guest", response_model=JoinGuestResponse, status_code=status.HTTP_201_CREATED)
async def join_barathon_as_guest(
    payload: JoinGuestPayload, request: Request, response: Response, db: Session = Depends(get_db),
):
    response.headers.update(admissions.NO_STORE)
    await admissions.admission_submit_limit(request)
    barathon = admissions.find_by_code(db, payload.join_code, lock=True)
    admissions.require_legacy_open(barathon)
    if barathon.status not in admissions.JOINABLE:
        raise admissions.error(400, "Impossible de rejoindre un barathon terminé ou annulé.")

    username = payload.username.strip()
    if not username:
        raise admissions.error(400, "Le pseudo ne peut pas être vide.")
    duplicate = db.scalar(
        select(BarathonParticipant.id).join(User).where(
            BarathonParticipant.barathon_id == barathon.id,
            func.lower(User.username) == username.lower(),
        )
    )
    if duplicate is not None:
        raise admissions.error(409, "Ce pseudo est déjà utilisé dans ce barathon.", "GUEST_USERNAME_TAKEN")

    guest, member = admissions.create_guest_member(db, barathon.id, username)
    db.commit()
    await websocket_service.notify_admitted_member(db, member)
    return JoinGuestResponse(access_token=admissions.guest_token(guest), user=guest, barathon=barathon)
