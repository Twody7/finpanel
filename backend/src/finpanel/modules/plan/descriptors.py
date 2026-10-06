"""What the plan module registers with core: its rounding setting (and, from Task 7, the
checklist's sync hook)."""

from __future__ import annotations

from typing import Any

from finpanel.core.registry import SettingDescriptor, SettingsRegistry, settings_registry
from finpanel.modules.plan.compute import ROUNDING_STEPS

ROUNDING_KEY = "plan.rounding_step"


def _rounding(value: Any) -> None:
    if value not in ROUNDING_STEPS:
        raise ValueError(f"must be one of {', '.join(ROUNDING_STEPS)}")


def register(reg: SettingsRegistry = settings_registry) -> None:
    """Idempotent. Called after the expenses descriptors, by the API and by the worker."""
    if not reg.has(ROUNDING_KEY):
        reg.register(
            SettingDescriptor(
                ROUNDING_KEY,
                "string",
                default="none",
                label_key="settings.plan.rounding",
                group="plan",
                validator=_rounding,
            )
        )
