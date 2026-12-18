"""Add durable daily places provider reservations."""
from alembic import op
import sqlalchemy as sa

revision = "c3f19e8a7b62"
down_revision = "d7b31825ec42"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "places_provider_daily_budgets",
        sa.Column("provider", sa.String(32), primary_key=True),
        sa.Column("utc_day", sa.String(10), primary_key=True),
        sa.Column("reservations", sa.Integer(), nullable=False),
    )


def downgrade():
    op.drop_table("places_provider_daily_budgets")
