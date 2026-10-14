"""rule amounts and labels, entries added by hand

Revision ID: 0007
Revises: 0006
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "bank_transaction",
        sa.Column("source", sa.String(length=6), server_default="bank", nullable=False),
    )
    op.create_check_constraint(
        "bank_transaction_source_ck", "bank_transaction", "source IN ('bank', 'manual')"
    )
    # After a downgrade and a re-upgrade, entries added by hand are known by their key alone:
    # "manual:<uuid>", with no bank id or reference. A sync keys a row on the bank's own
    # transaction id, else its entry reference (both also stored on the row), else
    # "sha256:<digest>"; so a bank id that happens to start with "manual:" has a non-null
    # provider_transaction_id or entry_reference and stays a bank row.
    op.execute(
        "UPDATE bank_transaction SET source = 'manual' "
        "WHERE dedupe_key LIKE 'manual:%' "
        "AND provider_transaction_id IS NULL AND entry_reference IS NULL"
    )
    op.add_column(
        "categorisation_rule",
        sa.Column("amount", sa.Numeric(precision=18, scale=4), nullable=True),
    )
    op.add_column(
        "categorisation_rule", sa.Column("amount_currency", sa.String(length=3), nullable=True)
    )
    op.add_column("categorisation_rule", sa.Column("label", sa.String(length=80), nullable=True))
    op.create_check_constraint(
        "categorisation_rule_amount_ck",
        "categorisation_rule",
        "(amount IS NULL) = (amount_currency IS NULL)",
    )
    op.create_check_constraint(
        "categorisation_rule_amount_nonzero_ck",
        "categorisation_rule",
        "amount IS NULL OR amount <> 0",
    )
    op.create_check_constraint(
        "categorisation_rule_label_ck",
        "categorisation_rule",
        "label IS NULL OR length(btrim(label)) > 0",
    )
    op.drop_constraint("categorisation_rule_pattern_uq", "categorisation_rule", type_="unique")
    op.create_unique_constraint(
        "categorisation_rule_pattern_uq",
        "categorisation_rule",
        ["household_id", "pattern", "amount", "amount_currency"],
        postgresql_nulls_not_distinct=True,
    )


def downgrade() -> None:
    # A rule with an amount means nothing without the column, and two of them may share a
    # pattern. As when a rule is deleted, what they sorted stays sorted, as the household's.
    # Deleting them cascades to their options and to their plan_line rows (a person's amount
    # or inclusion for a month's plan); a confirmed plan's frozen figures keep their lines.
    op.execute(
        "UPDATE bank_transaction SET counts_in_source = 'manual' "
        "WHERE counts_in_source = 'rule' AND rule_id IN "
        "(SELECT id FROM categorisation_rule WHERE amount IS NOT NULL)"
    )
    op.execute(
        "UPDATE bank_transaction SET triage_source = 'manual' "
        "WHERE triage_source = 'rule' AND rule_id IN "
        "(SELECT id FROM categorisation_rule WHERE amount IS NOT NULL)"
    )
    op.execute("DELETE FROM categorisation_rule WHERE amount IS NOT NULL")
    op.drop_constraint("categorisation_rule_pattern_uq", "categorisation_rule", type_="unique")
    op.create_unique_constraint(
        "categorisation_rule_pattern_uq", "categorisation_rule", ["household_id", "pattern"]
    )
    for name in (
        "categorisation_rule_label_ck",
        "categorisation_rule_amount_nonzero_ck",
        "categorisation_rule_amount_ck",
    ):
        op.drop_constraint(name, "categorisation_rule", type_="check")
    op.drop_column("categorisation_rule", "label")
    op.drop_column("categorisation_rule", "amount_currency")
    op.drop_column("categorisation_rule", "amount")
    op.drop_constraint("bank_transaction_source_ck", "bank_transaction", type_="check")
    op.drop_column("bank_transaction", "source")
