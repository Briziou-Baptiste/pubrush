from datetime import datetime, timezone
from typing import Optional


def utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Float,
    JSON,
    Numeric,
    String,
    UniqueConstraint,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    username: Mapped[str] = mapped_column(String(50), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    is_admin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    is_guest: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now, server_default=func.now())

    created_barathons: Mapped[list["Barathon"]] = relationship(
        back_populates="creator",
        cascade="all, delete-orphan"
    )

    barathon_links: Mapped[list["BarathonParticipant"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan"
    )

    saved_barathons: Mapped[list["SavedBarathon"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan"
    )


class BetaInvitation(Base):
    __tablename__ = "beta_invitations"

    id: Mapped[int] = mapped_column(primary_key=True)
    code_digest: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    used_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))


class Barathon(Base):
    __tablename__ = "barathons"
    __table_args__ = (
        CheckConstraint(
            "status IN ('planned', 'started', 'completed', 'stopped', 'failed')",
            name="chk_barathons_status",
        ),
        CheckConstraint(
            "invitation_mode IN ('open_code', 'manual_approval', 'closed')",
            name="chk_barathons_invitation_mode",
        ),
        CheckConstraint(
            "travel_time_between_bars_minutes >= 0",
            name="chk_barathons_travel_time",
        ),
        CheckConstraint(
            "max_time_in_bar_minutes > 0",
            name="chk_barathons_max_time_in_bar",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    start_datetime: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    end_datetime: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True, index=True)
    has_started: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="planned", server_default="planned")
    travel_time_between_bars_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    max_time_in_bar_minutes: Mapped[int] = mapped_column(Integer, nullable=False)

    created_by_user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    partner_event_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("partner_events.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    join_code: Mapped[Optional[str]] = mapped_column(
        String(12),
        unique=True,
        nullable=True,
        index=True,
    )

    invitation_mode: Mapped[str] = mapped_column(String(20), nullable=False, server_default="open_code")
    invitation_revision: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")

    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
    )

    creator: Mapped["User"] = relationship(back_populates="created_barathons")
    partner_event: Mapped[Optional["PartnerEvent"]] = relationship(back_populates="barathons")

    participants: Mapped[list["BarathonParticipant"]] = relationship(
        back_populates="barathon",
        cascade="all, delete-orphan",
    )

    stops: Mapped[list["BarathonStop"]] = relationship(
        back_populates="barathon",
        cascade="all, delete-orphan",
        order_by="BarathonStop.stop_order",
    )

    expenses: Mapped[list["BarathonExpense"]] = relationship(
        back_populates="barathon",
        cascade="all, delete-orphan",
    )


    @property
    def current_stop(self) -> Optional["BarathonStop"]:
        if self.status == "started":
            return next((stop for stop in self.stops if not stop.is_completed), None)
        return None

    @property
    def stop_timer(self) -> Optional[dict]:
        stop = self.current_stop
        if stop is None:
            return None

        def epoch_ms(value: Optional[datetime]) -> Optional[int]:
            return int(value.replace(tzinfo=timezone.utc).timestamp() * 1000) if value else None

        return {
            "stop_id": stop.id,
            "version": stop.timer_version,
            "started_at_ms": epoch_ms(stop.entered_at),
            "deadline_at_ms": epoch_ms(stop.timer_deadline_at),
            "paused_at_ms": epoch_ms(stop.timer_paused_at),
            "server_now_ms": epoch_ms(utc_now()),
            "duration_seconds": stop.timer_duration_seconds or self.max_time_in_bar_minutes * 60,
        }


class BarathonParticipant(Base):
    __tablename__ = "barathon_participants"
    __table_args__ = (
        UniqueConstraint("barathon_id", "user_id", name="uq_barathon_participant"),
        CheckConstraint(
            "role IN ('creator', 'participant', 'co_host')",
            name="chk_barathon_participants_role",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    barathon_id: Mapped[int] = mapped_column(
        ForeignKey("barathons.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    role: Mapped[str] = mapped_column(String(20), nullable=False, default="participant", server_default="participant")
    joined_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)

    barathon: Mapped["Barathon"] = relationship(back_populates="participants")
    user: Mapped["User"] = relationship(back_populates="barathon_links")


class BarathonJoinRequest(Base):
    __tablename__ = "barathon_join_requests"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'cancelled')",
            name="chk_join_requests_status",
        ),
        CheckConstraint("requester_id IS NOT NULL OR guest_name IS NOT NULL", name="chk_join_requests_identity"),
        Index(
            "uq_join_requests_pending_user", "barathon_id", "requester_id", unique=True,
            postgresql_where=text("status = 'pending' AND requester_id IS NOT NULL"),
            sqlite_where=text("status = 'pending' AND requester_id IS NOT NULL"),
        ),
        Index("ix_join_requests_queue", "barathon_id", "status", "expires_at"),
        Index("ix_join_requests_expiry", "status", "expires_at"),
        Index("ix_join_requests_retention", "decided_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    barathon_id: Mapped[int] = mapped_column(ForeignKey("barathons.id", ondelete="CASCADE"), nullable=False)
    requester_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    guest_name: Mapped[Optional[str]] = mapped_column(String(30))
    key_digest: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    decided_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    decided_by_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    participant_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("barathon_participants.id", ondelete="SET NULL"), index=True,
    )


class BarathonStop(Base):
    __tablename__ = "barathon_stops"
    __table_args__ = (
        UniqueConstraint("barathon_id", "stop_order", name="uq_barathon_stop_order"),
        CheckConstraint(
            "latitude >= -90 AND latitude <= 90",
            name="chk_barathon_stops_latitude",
        ),
        CheckConstraint(
            "longitude >= -180 AND longitude <= 180",
            name="chk_barathon_stops_longitude",
        ),
        CheckConstraint(
            "stop_order >= 1",
            name="chk_barathon_stops_order",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    barathon_id: Mapped[int] = mapped_column(
        ForeignKey("barathons.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    stop_type: Mapped[str] = mapped_column(String(20), nullable=False, default="bar", server_default="bar")
    latitude: Mapped[float] = mapped_column(Numeric(9, 6), nullable=False)
    longitude: Mapped[float] = mapped_column(Numeric(9, 6), nullable=False)
    stop_order: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
    )
    is_completed: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )
    
    entered_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime,
        nullable=True,
    )

    timer_deadline_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    timer_paused_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    timer_duration_seconds: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    timer_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")

    left_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime,
        nullable=True,
    )
    
    completed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime,
        nullable=True,
    )

    barathon: Mapped["Barathon"] = relationship(back_populates="stops")

class Role(Base):
    __tablename__ = "roles"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False, unique=True, index=True)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    participant_assignments: Mapped[list["BarathonParticipantRole"]] = relationship(
        back_populates="role",
        cascade="all, delete-orphan",
    )

class BarathonParticipantRole(Base):
    __tablename__ = "barathon_participant_roles"
    __table_args__ = (
        UniqueConstraint("barathon_id", "user_id", name="uq_barathon_role_user"),
        UniqueConstraint("barathon_id", "role_id", name="uq_barathon_role_unique"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    barathon_id: Mapped[int] = mapped_column(
        ForeignKey("barathons.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    role_id: Mapped[int] = mapped_column(
        ForeignKey("roles.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    barathon: Mapped["Barathon"] = relationship()
    user: Mapped["User"] = relationship()
    role: Mapped["Role"] = relationship(back_populates="participant_assignments")

class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    token: Mapped[str] = mapped_column(String(6), nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)

class BarathonExpense(Base):
    __tablename__ = "barathon_expenses"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    barathon_id: Mapped[int] = mapped_column(ForeignKey("barathons.id", ondelete="CASCADE"), nullable=False, index=True)
    payer_user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)
    is_refund: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")

    barathon: Mapped["Barathon"] = relationship(back_populates="expenses")
    payer: Mapped["User"] = relationship()
    beneficiaries: Mapped[list["BarathonExpenseBeneficiary"]] = relationship(back_populates="expense", cascade="all, delete-orphan")

class BarathonExpenseBeneficiary(Base):
    __tablename__ = "barathon_expense_beneficiaries"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    expense_id: Mapped[int] = mapped_column(ForeignKey("barathon_expenses.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)

    expense: Mapped["BarathonExpense"] = relationship(back_populates="beneficiaries")
    user: Mapped["User"] = relationship()


class SavedBarathon(Base):
    __tablename__ = "saved_barathons"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    travel_time_between_bars_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    max_time_in_bar_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=60)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)

    user: Mapped["User"] = relationship(back_populates="saved_barathons")
    stops: Mapped[list["SavedBarathonStop"]] = relationship(
        back_populates="saved_barathon",
        cascade="all, delete-orphan",
        order_by="SavedBarathonStop.stop_order",
    )


class SavedBarathonStop(Base):
    __tablename__ = "saved_barathon_stops"
    __table_args__ = (
        UniqueConstraint("saved_barathon_id", "stop_order", name="uq_saved_barathon_stop_order"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    saved_barathon_id: Mapped[int] = mapped_column(
        ForeignKey("saved_barathons.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    stop_type: Mapped[str] = mapped_column(String(20), nullable=False, default="bar", server_default="bar")
    latitude: Mapped[float] = mapped_column(Numeric(9, 6), nullable=False)
    longitude: Mapped[float] = mapped_column(Numeric(9, 6), nullable=False)
    stop_order: Mapped[int] = mapped_column(Integer, nullable=False)

    saved_barathon: Mapped["SavedBarathon"] = relationship(back_populates="stops")


class PartnerEvent(Base):
    __tablename__ = "partner_events"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    code: Mapped[str] = mapped_column(String(50), unique=True, index=True, nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    start_date: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    end_date: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    requires_ticket: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)

    barathons: Mapped[list["Barathon"]] = relationship(back_populates="partner_event")
    filters: Mapped[list["MapFilter"]] = relationship(
        secondary="event_map_filters",
        back_populates="events"
    )
    spots: Mapped[list["PartnerEventSpot"]] = relationship(
        back_populates="event",
        cascade="all, delete-orphan"
    )


class MapFilter(Base):
    __tablename__ = "map_filters"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String(50), unique=True, index=True, nullable=False)
    label: Mapped[str] = mapped_column(String(100), nullable=False)
    icon: Mapped[str] = mapped_column(String(100), nullable=False)
    osm_query: Mapped[str] = mapped_column(Text, nullable=False)
    google_type: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    is_global: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)

    events: Mapped[list["PartnerEvent"]] = relationship(
        secondary="event_map_filters",
        back_populates="filters"
    )


class EventMapFilter(Base):
    __tablename__ = "event_map_filters"
    __table_args__ = (
        UniqueConstraint("event_id", "filter_id", name="uq_event_map_filter"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    event_id: Mapped[int] = mapped_column(ForeignKey("partner_events.id", ondelete="CASCADE"), nullable=False, index=True)
    filter_id: Mapped[int] = mapped_column(ForeignKey("map_filters.id", ondelete="CASCADE"), nullable=False, index=True)


class EventTicket(Base):
    __tablename__ = "event_tickets"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    event_id: Mapped[int] = mapped_column(ForeignKey("partner_events.id", ondelete="CASCADE"), nullable=False, index=True)
    ticket_code: Mapped[str] = mapped_column(String(100), unique=True, index=True, nullable=False)
    is_used: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    used_by_user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    used_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    event: Mapped["PartnerEvent"] = relationship()
    used_by_user: Mapped[Optional["User"]] = relationship(foreign_keys=[used_by_user_id])


class PartnerEventUser(Base):
    __tablename__ = "partner_event_users"
    __table_args__ = (
        UniqueConstraint("event_id", "user_id", name="uq_partner_event_user"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    event_id: Mapped[int] = mapped_column(ForeignKey("partner_events.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    joined_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)

    event: Mapped["PartnerEvent"] = relationship()
    user: Mapped["User"] = relationship()


class PartnerEventSpot(Base):
    __tablename__ = "partner_event_spots"
    __table_args__ = (
        CheckConstraint(
            "latitude >= -90 AND latitude <= 90",
            name="chk_partner_event_spots_latitude",
        ),
        CheckConstraint(
            "longitude >= -180 AND longitude <= 180",
            name="chk_partner_event_spots_longitude",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    event_id: Mapped[int] = mapped_column(
        ForeignKey("partner_events.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    spot_type: Mapped[str] = mapped_column(String(50), nullable=False)  # 'bar', 'security', 'water', 'first_aid', 'other'
    latitude: Mapped[float] = mapped_column(Numeric(9, 6), nullable=False)
    longitude: Mapped[float] = mapped_column(Numeric(9, 6), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)

    event: Mapped["PartnerEvent"] = relationship(back_populates="spots")


class AppUsageLog(Base):
    __tablename__ = "app_usage_logs"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    action: Mapped[str] = mapped_column(String(50), nullable=False)  # 'login' or 'use_app'
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=utc_now)

    user: Mapped["User"] = relationship()


class PhotoSecureGuest(Base):
    __tablename__ = "photo_secure_guests"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    barathon_id = Column(Integer, ForeignKey("barathons.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    user: Mapped["User"] = relationship()
    barathon: Mapped["Barathon"] = relationship()


# Import all Photo models so Base.metadata knows about them
from app.photo_models import (
    PhotoChallenge,
    PhotoAudience,
    PhotoAnswer,
    PhotoResult,
    PhotoMedia,
    PhotoRateEvent,
)







class WebSession(Base):
    __tablename__ = "web_sessions"

    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    participant_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("barathon_participants.id", ondelete="CASCADE"), index=True,
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)


class WsTicket(Base):
    __tablename__ = "ws_tickets"
    __table_args__ = (
        CheckConstraint("(session_digest IS NULL) <> (admission_id IS NULL)", name="ck_ws_tickets_owner"),
    )

    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    target: Mapped[str] = mapped_column(String(48))
    session_digest: Mapped[Optional[str]] = mapped_column(
        ForeignKey("web_sessions.digest", ondelete="CASCADE"), index=True,
    )
    admission_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("barathon_join_requests.id", ondelete="CASCADE"), index=True,
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)


class PlacesProviderDailyBudget(Base):
    __tablename__ = "places_provider_daily_budgets"

    provider: Mapped[str] = mapped_column(String(32), primary_key=True)
    utc_day: Mapped[str] = mapped_column(String(10), primary_key=True)
    reservations: Mapped[int] = mapped_column(Integer, nullable=False)


class PlacesPublicVenue(Base):
    __tablename__ = "places_public_venues"
    __table_args__ = (Index("ix_places_public_venues_coordinates", "latitude", "longitude"),)

    source_id: Mapped[str] = mapped_column(String(96), primary_key=True)
    category: Mapped[str] = mapped_column(String(32), nullable=False)
    latitude: Mapped[float] = mapped_column(Numeric(9, 6), nullable=False)
    longitude: Mapped[float] = mapped_column(Numeric(9, 6), nullable=False)


class PlacesProviderRollingBudget(Base):
    __tablename__ = "places_provider_rolling_budgets"

    provider: Mapped[str] = mapped_column(String(32), primary_key=True)
    reservations: Mapped[list[float]] = mapped_column(JSON, nullable=False)
    blocked_until: Mapped[float] = mapped_column(Float, nullable=False)
