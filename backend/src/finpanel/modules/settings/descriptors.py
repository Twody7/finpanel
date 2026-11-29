from __future__ import annotations

from typing import Any

from finpanel.core.registry import SettingDescriptor, SettingsRegistry
from finpanel.modules.settings.keypair import validate_private_key_pem

# The page Admin's children's savings switch shows and hides (`household.service`). Dropping it
# through PUT/DELETE /settings is refused as the switch refuses it (settings/router.py).
CHILDREN_PAGE = "children"
PAGES = [
    "home",
    "expenses",
    "plan",
    "investments",
    "networth",
    "utilities",
    CHILDREN_PAGE,
    "trackers",
]
# Children's savings stays off until the household switches it on.
DEFAULT_PAGES = ["home", "expenses", "plan", "investments", "networth", "utilities", "trackers"]


def _range(lo: int, hi: int):  # type: ignore[no-untyped-def]
    def check(v: Any) -> None:
        if not lo <= int(v) <= hi:
            raise ValueError(f"must be between {lo} and {hi}")

    return check


def _pages(v: Any) -> None:
    if not isinstance(v, list) or any(p not in PAGES for p in v):
        raise ValueError(f"must be a list drawn from {PAGES}")


def register_all(reg: SettingsRegistry) -> None:
    reg.register(
        SettingDescriptor(
            "security.session_idle_minutes",
            "integer",
            default=30,
            label_key="settings.security.idle",
            group="security",
            validator=_range(5, 240),
        )
    )
    reg.register(
        SettingDescriptor(
            "security.session_max_hours",
            "integer",
            default=12,
            label_key="settings.security.max",
            group="security",
            validator=_range(1, 168),
        )
    )
    reg.register(
        SettingDescriptor(
            "security.audit_retention_days",
            "integer",
            default=365,
            label_key="settings.security.audit_retention",
            group="security",
            validator=_range(30, 3650),
        )
    )
    reg.register(
        SettingDescriptor(
            "navigation.enabled_pages",
            "json",
            default=DEFAULT_PAGES,
            label_key="settings.navigation.pages",
            group="general",
            validator=_pages,
        )
    )
    reg.register(
        SettingDescriptor(
            "enable_banking.app_id",
            "string",
            label_key="settings.eb.app_id",
            group="enable_banking",
        )
    )
    reg.register(
        SettingDescriptor(
            "enable_banking.private_key",
            "pem",
            is_secret=True,
            label_key="settings.eb.private_key",
            group="enable_banking",
            validator=validate_private_key_pem,
        )
    )
    reg.register(
        SettingDescriptor(
            "pricing.coingecko.api_key",
            "string",
            is_secret=True,
            label_key="settings.pricing.coingecko",
            group="pricing",
        )
    )
    reg.register(
        SettingDescriptor(
            "pricing.alpha_vantage.api_key",
            "string",
            is_secret=True,
            label_key="settings.pricing.alpha_vantage",
            group="pricing",
        )
    )
