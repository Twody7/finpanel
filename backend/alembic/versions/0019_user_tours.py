"""guided tours per person: the tours seen and whether they are off

Revision ID: 0019
Revises: 0018
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "user",
        sa.Column(
            "tours",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
    )
    # People who were here before tours existed start with them off: only new installs get them.
    op.execute("""UPDATE "user" SET tours = '{"seen": [], "off": true}'::jsonb""")


def downgrade() -> None:
    op.drop_column("user", "tours")
