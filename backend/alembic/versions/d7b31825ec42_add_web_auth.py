"""Add web sessions and single-use WebSocket tickets."""

from alembic import op
import sqlalchemy as sa

revision = "d7b31825ec42"
down_revision = "f2d18a7c9b31"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "web_sessions",
        sa.Column("digest", sa.String(64), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("participant_id", sa.Integer(), sa.ForeignKey("barathon_participants.id", ondelete="CASCADE")),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
    )
    for column in ("user_id", "participant_id", "expires_at"):
        op.create_index(f"ix_web_sessions_{column}", "web_sessions", [column])

    op.create_table(
        "ws_tickets",
        sa.Column("digest", sa.String(64), primary_key=True),
        sa.Column("target", sa.String(48), nullable=False),
        sa.Column("session_digest", sa.String(64), sa.ForeignKey("web_sessions.digest", ondelete="CASCADE")),
        sa.Column("admission_id", sa.String(32), sa.ForeignKey("barathon_join_requests.id", ondelete="CASCADE")),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("(session_digest IS NULL) <> (admission_id IS NULL)", name="ck_ws_tickets_owner"),
    )
    for column in ("session_digest", "admission_id", "expires_at"):
        op.create_index(f"ix_ws_tickets_{column}", "ws_tickets", [column])


def downgrade():
    op.drop_table("ws_tickets")
    op.drop_table("web_sessions")
