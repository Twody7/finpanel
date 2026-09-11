"""prune_audit_log: executable by its owner only, not by PUBLIC

Revision ID: 0004
Revises: 0003
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # SECURITY DEFINER functions are executable by PUBLIC unless said otherwise.
    op.execute("REVOKE EXECUTE ON FUNCTION prune_audit_log(integer) FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION prune_audit_log(integer) TO CURRENT_USER")


def downgrade() -> None:
    op.execute("GRANT EXECUTE ON FUNCTION prune_audit_log(integer) TO PUBLIC")
