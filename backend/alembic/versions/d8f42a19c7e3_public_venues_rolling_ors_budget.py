"""Durable public venue provenance and ORS rolling quota."""
from alembic import op
import sqlalchemy as sa

revision = "d8f42a19c7e3"
down_revision = "c3f19e8a7b62"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "places_public_venues",
        sa.Column("source_id", sa.String(96), primary_key=True),
        sa.Column("category", sa.String(32), nullable=False),
        sa.Column("latitude", sa.Numeric(9, 6), nullable=False),
        sa.Column("longitude", sa.Numeric(9, 6), nullable=False),
    )
    op.create_index("ix_places_public_venues_coordinates", "places_public_venues", ["latitude", "longitude"])
    op.create_table(
        "places_provider_rolling_budgets",
        sa.Column("provider", sa.String(32), primary_key=True),
        sa.Column("reservations", sa.JSON(), nullable=False),
        sa.Column("blocked_until", sa.Float(), nullable=False),
    )


def downgrade():
    op.drop_table("places_provider_rolling_budgets")
    op.drop_index("ix_places_public_venues_coordinates", table_name="places_public_venues")
    op.drop_table("places_public_venues")
