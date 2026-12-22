from datetime import datetime, timezone
from typing import Literal, Optional
from pydantic import BaseModel, EmailStr, Field, PrivateAttr, field_validator


class UserCreate(BaseModel):
    email: EmailStr
    username: str = Field(min_length=3, max_length=50)
    password: str = Field(min_length=8, max_length=128)
    beta_invite_code: Optional[str] = None

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str) -> str:
        clean = value.strip()
        if len(clean) < 3:
            raise ValueError("Le nom d'utilisateur doit contenir au moins 3 caractères.")
        if any(char in clean for char in "<>\"'/\\;"):
            raise ValueError("Le nom d'utilisateur contient des caractères non autorisés.")
        return clean


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class UserPublicRead(BaseModel):
    id: int
    username: str
    is_guest: bool = False

    model_config = {
        "from_attributes": True
    }


class UserRead(BaseModel):
    id: int
    email: EmailStr
    username: str
    is_admin: bool
    is_guest: bool = False

    model_config = {
        "from_attributes": True
    }


class AdminUserRead(UserRead):
    is_active: bool


class BetaInvitationCreate(BaseModel):
    expires_in_hours: int = Field(default=168, ge=1, le=720, strict=True)


class BetaInvitationRead(BaseModel):
    id: int
    created_at: datetime
    expires_at: datetime
    used_at: Optional[datetime]
    revoked_at: Optional[datetime]
    user_id: Optional[int]

    model_config = {"from_attributes": True}

    @field_validator("created_at", "expires_at", "used_at", "revoked_at")
    @classmethod
    def as_utc(cls, value: Optional[datetime]) -> Optional[datetime]:
        if value is None:
            return None
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


class BetaInvitationIssued(BetaInvitationRead):
    code: str


class WebSessionResponse(BaseModel):
    user: UserRead
    csrf_token: str
    expires_at: datetime


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class MeResponse(BaseModel):
    id: int
    email: EmailStr
    username: str
    is_admin: bool
    is_guest: bool = False

    model_config = {
        "from_attributes": True
    }


class BarathonStopCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    stop_type: str = Field(default="bar")
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    stop_order: int = Field(ge=1)

    @field_validator("stop_type")
    @classmethod
    def validate_stop_type(cls, value: str) -> str:
        allowed = {"bar", "food", "meeting_point", "other"}
        if value not in allowed:
            raise ValueError(f"stop_type must be one of: {', '.join(sorted(allowed))}")
        return value

    @field_validator("latitude")
    @classmethod
    def validate_latitude(cls, value: float) -> float:
        if value < -90 or value > 90:
            raise ValueError("latitude must be between -90 and 90")
        return value

    @field_validator("longitude")
    @classmethod
    def validate_longitude(cls, value: float) -> float:
        if value < -180 or value > 180:
            raise ValueError("longitude must be between -180 and 180")
        return value


class BarathonStopRead(BaseModel):
    id: int
    name: str
    stop_type: str
    latitude: float
    longitude: float
    stop_order: int
    is_completed: bool
    completed_at: Optional[datetime] = None

    model_config = {
        "from_attributes": True
    }


class UpdateBarathonStartDatetime(BaseModel):
    start_datetime: datetime

class BarathonParticipantRead(BaseModel):
    id: int
    role: str
    user: UserPublicRead

    model_config = {
        "from_attributes": True
    }


InvitationMode = Literal["manual_approval", "open_code", "closed"]


class BarathonCreate(BaseModel):
    invitation_mode: Optional[InvitationMode] = None
    name: str = Field(min_length=1, max_length=255)
    start_datetime: datetime
    end_datetime: datetime
    travel_time_between_bars_minutes: int = Field(ge=0)
    max_time_in_bar_minutes: int = Field(gt=0)
    participant_user_ids: list[int] = Field(default_factory=list, max_length=50)
    stops: list[BarathonStopCreate] = Field(default_factory=list, max_length=50)
    partner_event_id: Optional[int] = None


class StopTimerRead(BaseModel):
    stop_id: int
    version: int
    started_at_ms: Optional[int]
    deadline_at_ms: Optional[int]
    paused_at_ms: Optional[int]
    server_now_ms: int
    duration_seconds: int


class StopTimerAction(BaseModel):
    action: Literal["start", "pause", "resume", "set_duration"]
    version: int = Field(ge=0, strict=True)
    duration_seconds: Optional[int] = Field(default=None, ge=60, le=86400, strict=True)


class BarathonRead(BaseModel):
    can_end: bool = False
    invitation_mode: InvitationMode = "open_code"
    invitation_revision: int = 0
    id: int
    name: str
    start_datetime: datetime
    end_datetime: Optional[datetime] = None
    has_started: bool
    status: str
    travel_time_between_bars_minutes: int
    max_time_in_bar_minutes: int
    created_by_user_id: int
    started_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None
    join_code: Optional[str] = None
    participants: list[BarathonParticipantRead] = []
    stops: list[BarathonStopRead] = []
    partner_event_id: Optional[int] = None

    stop_timer: Optional[StopTimerRead] = None

    model_config = {
        "from_attributes": True
    }

class BarathonParticipantsUpdate(BaseModel):
    participant_user_ids: list[int] = Field(default_factory=list, max_length=50)

class ActiveBarathonStopRead(BaseModel):
    id: int
    name: str
    stop_type: str
    latitude: float
    longitude: float
    stop_order: int
    is_completed: bool
    completed_at: Optional[datetime] = None

    model_config = {
        "from_attributes": True
    }


class ActiveBarathonRead(BaseModel):
    can_end: bool = False
    invitation_mode: InvitationMode = "open_code"
    invitation_revision: int = 0
    id: int
    name: str
    status: str
    start_datetime: datetime
    end_datetime: Optional[datetime] = None
    max_time_in_bar_minutes: int
    travel_time_between_bars_minutes: int
    created_by_user_id: Optional[int] = None
    join_code: Optional[str] = None
    stops: list[ActiveBarathonStopRead] = []

    stop_timer: Optional[StopTimerRead] = None

    model_config = {
        "from_attributes": True
    }

class RoleRead(BaseModel):
    id: int
    name: str
    description: Optional[str] = None

    model_config = {
        "from_attributes": True
    }
class BarathonParticipantWithUserRead(BaseModel):
    id: int
    role: str
    user: UserPublicRead

    model_config = {
        "from_attributes": True
    }
class BarathonParticipantRoleAssignmentInput(BaseModel):
    user_id: int
    role_id: int
    
class AssignBarathonRolesPayload(BaseModel):
    assignments: list[BarathonParticipantRoleAssignmentInput]
    
class BarathonParticipantRoleRead(BaseModel):
    id: int
    assigned_at: datetime
    user: UserPublicRead
    role: RoleRead

    model_config = {
        "from_attributes": True
    }

class PasswordResetRequest(BaseModel):
    email: EmailStr

class PasswordResetConfirm(BaseModel):
    email: EmailStr
    code: str = Field(min_length=6, max_length=6)
    new_password: str = Field(min_length=8, max_length=128)

class PasswordChangeRequest(BaseModel):
    old_password: str
    new_password: str = Field(min_length=8, max_length=128)

class ExpenseCreate(BaseModel):
    payer_user_id: int
    amount: float = Field(gt=0)
    description: Optional[str] = Field(default=None, max_length=255)
    beneficiary_user_ids: list[int] = Field(min_length=1)
    is_refund: bool = False

class ExpenseRead(BaseModel):
    id: int
    payer_user_id: int
    payer_username: str
    amount: float
    description: Optional[str]
    beneficiary_user_ids: list[int]
    created_at: datetime
    is_refund: bool

    model_config = {
        "from_attributes": True
    }

class UserBalanceRead(BaseModel):
    user_id: int
    username: str
    paid_amount: float
    debt_amount: float
    balance: float

class BarathonExpensesReport(BaseModel):
    expenses: list[ExpenseRead]
    balances: list[UserBalanceRead]

class BarSearchResult(BaseModel):
    # Populated only by trusted server-side provider parsers; excluded from API JSON.
    _public_source: Optional[tuple[str, Optional[str]]] = PrivateAttr(default=None)
    name: str
    street: Optional[str] = None
    city: Optional[str] = None
    country: Optional[str] = None
    latitude: float
    longitude: float
    stop_type: str
    estimated_minutes: Optional[int] = None

class UserUpdatePayload(BaseModel):
    username: str = Field(min_length=3, max_length=50)

class UserStatsResponse(BaseModel):
    barathons_created: int
    barathons_completed: int
    bars_visited: int

class MyBarathonBalanceRead(BaseModel):
    barathon_id: int
    barathon_name: str
    balance: float
    status: str

class SavedBarathonStopRead(BaseModel):
    id: int
    name: str
    stop_type: str
    latitude: float
    longitude: float
    stop_order: int

    model_config = {
        "from_attributes": True
    }

class SavedBarathonRead(BaseModel):
    id: int
    user_id: int
    name: str
    travel_time_between_bars_minutes: int
    max_time_in_bar_minutes: int
    created_at: datetime
    stops: list[SavedBarathonStopRead]

    model_config = {
        "from_attributes": True
    }

class SaveBarathonPayload(BaseModel):
    name: str = Field(min_length=1, max_length=255)


class PartnerEventRead(BaseModel):
    id: int
    name: str
    code: str
    description: Optional[str] = None
    is_active: bool
    start_date: Optional[datetime] = None
    end_date: Optional[datetime] = None
    requires_ticket: bool = False
    is_unlocked: bool = True

    model_config = {
        "from_attributes": True
    }


class MapFilterRead(BaseModel):
    id: int
    key: str
    label: str
    icon: str
    is_global: bool

    model_config = {
        "from_attributes": True
    }


class PartnerEventSpotCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    spot_type: str = Field(..., min_length=1, max_length=50)
    latitude: float
    longitude: float
    description: Optional[str] = None

    @field_validator("latitude")
    @classmethod
    def validate_latitude(cls, value: float) -> float:
        if value < -90 or value > 90:
            raise ValueError("latitude must be between -90 and 90")
        return value

    @field_validator("longitude")
    @classmethod
    def validate_longitude(cls, value: float) -> float:
        if value < -180 or value > 180:
            raise ValueError("longitude must be between -180 and 180")
        return value


class PartnerEventSpotRead(BaseModel):
    id: int
    event_id: int
    name: str
    spot_type: str
    latitude: float
    longitude: float
    description: Optional[str] = None
    created_at: datetime

    model_config = {
        "from_attributes": True
    }


class ReplaceBarathonStopPayload(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    latitude: float
    longitude: float
    stop_type: str = "bar"
    reason: str = Field(min_length=1, max_length=100)

    @field_validator("latitude")
    @classmethod
    def validate_latitude(cls, value: float) -> float:
        if value < -90 or value > 90:
            raise ValueError("latitude must be between -90 and 90")
        return value

    @field_validator("longitude")
    @classmethod
    def validate_longitude(cls, value: float) -> float:
        if value < -180 or value > 180:
            raise ValueError("longitude must be between -180 and 180")
        return value


class AddBarathonStopPayload(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    latitude: float
    longitude: float
    stop_type: str = "bar"
    position: str = "after_current"  # "before_current", "after_current", "at_end"
    current_stop_id: Optional[int] = None

    @field_validator("latitude")
    @classmethod
    def validate_latitude(cls, value: float) -> float:
        if value < -90 or value > 90:
            raise ValueError("latitude must be between -90 and 90")
        return value

    @field_validator("longitude")
    @classmethod
    def validate_longitude(cls, value: float) -> float:
        if value < -180 or value > 180:
            raise ValueError("longitude must be between -180 and 180")
        return value


class BarathonPreviewByCode(BaseModel):
    id: int
    name: str
    join_code: str
    status: str
    start_datetime: datetime
    creator_username: str
    stops_count: int
    participants_count: int

    model_config = {
        "from_attributes": True
    }


class JoinGuestPayload(BaseModel):
    join_code: str = Field(..., min_length=3, max_length=20)
    username: str = Field(..., min_length=2, max_length=30)


class JoinGuestResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserRead
    barathon: ActiveBarathonRead




