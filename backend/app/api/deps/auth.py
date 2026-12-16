from typing import Optional

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.rate_limiter import InMemoryRateLimiter
from app.db import get_db
from app.models import User
from app.security import decode_access_token
from app.services import web_auth

bearer_scheme = HTTPBearer(auto_error=False)
auth_limiter = InMemoryRateLimiter(requests_limit=10, window_seconds=60)


def get_optional_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> Optional[User]:
    if web_auth.COOKIE_NAME in request.cookies:
        if "authorization" in request.headers:
            raise HTTPException(401, "Les modes d’authentification doivent être utilisés séparément.")
        session = web_auth.require_session(request, db)
        user = db.get(User, session.user_id, populate_existing=True)
        if user is None:
            raise HTTPException(401, "Session web invalide ou expirée.")
        return user
    if credentials is not None:
        return resolve_authenticated_user(db, credentials.credentials)
    if "authorization" in request.headers:
        raise HTTPException(401, "Session invalide.")
    return None


def get_current_user(user: Optional[User] = Depends(get_optional_user)) -> User:
    if user is None:
        raise HTTPException(401, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})
    return user


def resolve_authenticated_user(db: Session, token: str) -> User:
    payload = decode_access_token(token)

    if not payload or payload.get("scope") is not None:
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    user_id = payload.get("sub")
    try:
        user_id = int(user_id)
    except (TypeError, ValueError):
        raise HTTPException(status_code=401, detail="Invalid token payload") from None

    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=401, detail="User not found")

    return user
