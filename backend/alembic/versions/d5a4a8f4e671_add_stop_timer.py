"""Persist the shared timer on barathon stops."""

import sqlalchemy as sa
from alembic import op

revision = "d5a4a8f4e671"
down_revision = "b1c2d3e4f5a6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("barathon_stops", sa.Column("timer_deadline_at", sa.DateTime(), nullable=True))
    op.add_column("barathon_stops", sa.Column("timer_paused_at", sa.DateTime(), nullable=True))
    op.add_column("barathon_stops", sa.Column("timer_duration_seconds", sa.Integer(), nullable=True))
    op.add_column(
        "barathon_stops",
        sa.Column("timer_version", sa.Integer(), server_default="0", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("barathon_stops", "timer_version")
    op.drop_column("barathon_stops", "timer_duration_seconds")
    op.drop_column("barathon_stops", "timer_paused_at")
    op.drop_column("barathon_stops", "timer_deadline_at")
