"""household people: a first sign-in to finish (temporary password, 2FA) before the app opens

Revision ID: 0013
Revises: 0012
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # A person already here chose their own password: nothing to replace.
    op.add_column(
        "user",
        sa.Column(
            "must_change_password", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )
    op.add_column("user", sa.Column("sign_in_deadline", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "user", sa.Column("totp_pending_secret_encrypted", sa.LargeBinary(), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("user", "totp_pending_secret_encrypted")
    op.drop_column("user", "sign_in_deadline")
    op.drop_column("user", "must_change_password")
