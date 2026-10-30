"""exchange connections: Kraken's read-only key per account, and Kraken's ledger entries

Revision ID: 0010
Revises: 0009
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "exchange_connection",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("account_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("key_encrypted", sa.LargeBinary(), nullable=False),
        sa.Column("secret_encrypted", sa.LargeBinary(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.CheckConstraint("provider IN ('kraken')", name="exchange_connection_provider_ck"),
        sa.CheckConstraint("status IN ('active', 'failed')", name="exchange_connection_status_ck"),
        sa.ForeignKeyConstraint(["account_id"], ["account.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("account_id", name="exchange_connection_account_uq"),
    )
    # Kraken's units are written to the ledger by its sync, as their own source.
    op.drop_constraint("ledger_entry_source_ck", "ledger_entry", type_="check")
    op.create_check_constraint(
        "ledger_entry_source_ck",
        "ledger_entry",
        "source IN ('manual', 'import_xtb', 'import_degiro', 'kraken')",
    )


def downgrade() -> None:
    # Kraken's entries exist only through the connections below; they go with them.
    op.execute("DELETE FROM ledger_entry WHERE source = 'kraken'")
    op.drop_constraint("ledger_entry_source_ck", "ledger_entry", type_="check")
    op.create_check_constraint(
        "ledger_entry_source_ck",
        "ledger_entry",
        "source IN ('manual', 'import_xtb', 'import_degiro')",
    )
    op.drop_table("exchange_connection")
