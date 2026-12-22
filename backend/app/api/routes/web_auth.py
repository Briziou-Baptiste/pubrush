from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.deps.auth import auth_limiter
from app.core.rate_limiter import InMemoryRateLimiter
from app.db import get_db
from app.models import AppUsageLog, Barathon, User, WebSession, utc_now
from app.schemas import UserLogin, WebSessionResponse
from app.services import admission_service as admissions, web_auth
from app.websocket.registry import ws_manager

router = APIRouter(prefix="/auth", tags=["web authentication"])
ticket_limiter = InMemoryRateLimiter(requests_limit=60, window_seconds=60, max_identifiers=4096)


class WsTicketRequest(BaseModel):
    scope: Literal["me", "barathon"]
    barathon_id: Optional[int] = Field(default=None, gt=0, le=2**31 - 1, strict=True)

    @model_validator(mode="after")
    def check_target(self):
        if (self.scope == "barathon") != (self.barathon_id is not None):
            raise ValueError("barathon_id est requis uniquement pour scope=barathon")
        return self


@router.post("/login", response_model=WebSessionResponse, dependencies=[Depends(auth_limiter)])
async def login_web(
    payload: UserLogin, request: Request, response: Response, db: Session = Depends(get_db),
):
    # Password verification runs in a worker; serialize session issuance with password changes.
    web_auth.require_origin(request)
    user = await run_in_threadpool(web_auth.verify_login, db, payload.email, payload.password, lock=True)
    if user.is_guest:
        raise HTTPException(401, "Email ou mot de passe incorrect")
    db.add(AppUsageLog(user_id=user.id, action="login"))
    previous = request.cookies.get(web_auth.COOKIE_NAME)
    result = web_auth.start_session(db, request, response, user)
    if web_auth.valid_secret(previous):
        ws_manager.invalidate_web_sessions({web_auth.digest(previous)})
    return result


@router.get("/session", response_model=WebSessionResponse)
def read_session(request: Request, db: Session = Depends(get_db)):
    session = web_auth.require_session(request, db)
    user = db.get(User, session.user_id, populate_existing=True)
    if user is None or not user.is_active:
        raise HTTPException(401, "Session web invalide ou expirée.")
    return web_auth.session_payload(user, request.cookies[web_auth.COOKIE_NAME], session)


@router.post("/logout", status_code=204)
async def logout_web(request: Request, response: Response, db: Session = Depends(get_db)):
    session = web_auth.require_session(request, db)
    session_digest = session.digest
    web_auth.revoke_session(db, request.cookies[web_auth.COOKIE_NAME])
    db.commit()
    ws_manager.invalidate_web_sessions({session_digest})
    response.delete_cookie(web_auth.COOKIE_NAME, httponly=True, secure=True, samesite="strict")


@router.post("/ws-ticket")
def ws_ticket(payload: WsTicketRequest, request: Request, db: Session = Depends(get_db)):
    session = web_auth.require_session(request, db)
    ticket_limiter.check_key(f"user:{session.user_id}")
    target = payload.scope
    if payload.scope == "barathon":
        barathon = db.get(Barathon, payload.barathon_id)
        if (
            barathon is None or barathon.status not in admissions.JOINABLE
            or not admissions.is_member(db, barathon, session.user_id)
        ):
            raise HTTPException(403, "Accès temps réel interdit.")
        target = f"barathon:{barathon.id}"

    # Lock the issuing session while inserting its FK. Logout and account revocation
    # either win first or cascade to the ticket in the same transaction.
    active_digest = db.scalar(select(WebSession.digest).where(
        WebSession.digest == session.digest, WebSession.expires_at > utc_now(),
    ).with_for_update())
    if active_digest is None:
        raise HTTPException(401, "Session web invalide ou expirée.")
    return web_auth.issue_ticket(db, target, session_digest=active_digest)
