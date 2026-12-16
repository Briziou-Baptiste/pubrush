from fastapi import Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload
from app.db import get_db
from app.models import Barathon, BarathonParticipant, User
from app.api.deps.auth import get_current_user
from app.services.admission_service import lock_barathon

def get_barathon_with_access(
    barathon_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
) -> Barathon:
    return _load_barathon_with_access(barathon_id, db, current_user)


def get_locked_barathon_with_access(
    barathon_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
) -> Barathon:
    lock_barathon(db, barathon_id)
    return _load_barathon_with_access(barathon_id, db, current_user)


def _load_barathon_with_access(barathon_id: int, db: Session, current_user: User) -> Barathon:
    query = (
        select(Barathon)
        .options(
            joinedload(Barathon.stops),
            selectinload(Barathon.participants).selectinload(BarathonParticipant.user)
        )
        .where(Barathon.id == barathon_id)
    )
    barathon = db.execute(query.execution_options(populate_existing=True)).unique().scalar_one_or_none()
    
    if not barathon:
        raise HTTPException(status_code=404, detail="Barathon introuvable")

    is_creator = barathon.created_by_user_id == current_user.id
    is_participant = any(link.user_id == current_user.id for link in barathon.participants)

    if not is_creator and not is_participant and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Accès interdit")

    return barathon
