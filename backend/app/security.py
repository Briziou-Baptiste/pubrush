import os
import warnings
from datetime import datetime, timedelta, timezone
from typing import Optional
from dotenv import load_dotenv

from jose import JWTError, jwt
from pwdlib import PasswordHash

if os.getenv("PYTHON_DOTENV_DISABLED") != "1":
    if os.getenv("APP_ENV") == "staging" and os.path.exists(".env.staging"):
        load_dotenv(".env.staging")
    else:
        load_dotenv()

SECRET_KEY = os.getenv("JWT_SECRET_KEY")
is_production = (
    os.getenv("ENVIRONMENT", "").lower() == "production"
    or bool(os.getenv("KUBERNETES_SERVICE_HOST"))
)

if not SECRET_KEY or SECRET_KEY == "CHANGE_ME_SUPER_SECRET_KEY_DEV_ONLY":
    if is_production:
        raise RuntimeError(
            "CRITICAL SECURITY ERROR: JWT_SECRET_KEY is not configured or using default dev key in production!"
        )
    warnings.warn(
        "JWT_SECRET_KEY is not configured or using dev default. Set JWT_SECRET_KEY in production."
    )
    SECRET_KEY = SECRET_KEY or "CHANGE_ME_SUPER_SECRET_KEY_DEV_ONLY"

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7

password_hash = PasswordHash.recommended()


def hash_password(password: str) -> str:
    return password_hash.hash(password)


def verify_password(password: str, hashed_password: str) -> bool:
    return password_hash.verify(password, hashed_password)


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def decode_access_token(token: str, *, admission_ticket: bool = False) -> Optional[dict]:
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        if (payload.get("scope") == "admission_ws") != admission_ticket:
            return None
        return payload
    except JWTError:
        return None
