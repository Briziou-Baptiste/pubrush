"""Add invitation controls while keeping existing codes open."""

import sqlalchemy as sa
from alembic import op

revision = "f2d18a7c9b31"
down_revision = "d5a4a8f4e671"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "barathons", sa.Column("invitation_mode", sa.String(20), nullable=False, server_default="open_code"),
    )
    op.add_column(
        "barathons", sa.Column("invitation_revision", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_check_constraint(
        "chk_barathons_invitation_mode", "barathons",
        "invitation_mode IN ('open_code', 'manual_approval', 'closed')",
    )
    op.create_table(
        "barathon_join_requests",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("barathon_id", sa.Integer(), sa.ForeignKey("barathons.id", ondelete="CASCADE"), nullable=False),
        sa.Column("requester_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE")),
        sa.Column("guest_name", sa.String(30)),
        sa.Column("key_digest", sa.String(64), nullable=False, unique=True),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("decided_at", sa.DateTime()),
        sa.Column("decided_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("participant_id", sa.Integer(), sa.ForeignKey("barathon_participants.id", ondelete="SET NULL")),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'cancelled')", name="chk_join_requests_status",
        ),
        sa.CheckConstraint("requester_id IS NOT NULL OR guest_name IS NOT NULL", name="chk_join_requests_identity"),
    )
    op.create_index(
        "uq_join_requests_pending_user", "barathon_join_requests", ["barathon_id", "requester_id"],
        unique=True, postgresql_where=sa.text("status = 'pending' AND requester_id IS NOT NULL"),
    )
    for name in ("requester_id", "decided_by_id", "participant_id"):
        op.create_index(f"ix_barathon_join_requests_{name}", "barathon_join_requests", [name])
    op.create_index("ix_join_requests_queue", "barathon_join_requests", ["barathon_id", "status", "expires_at"])
    op.create_index("ix_join_requests_expiry", "barathon_join_requests", ["status", "expires_at"])
    op.create_index("ix_join_requests_retention", "barathon_join_requests", ["decided_at"])


def downgrade() -> None:
    op.drop_table("barathon_join_requests")
    op.drop_constraint("chk_barathons_invitation_mode", "barathons", type_="check")
    op.drop_column("barathons", "invitation_revision")
    op.drop_column("barathons", "invitation_mode")
