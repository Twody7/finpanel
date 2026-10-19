"""What the gdrive module registers with core: its settings and its connection test."""

from __future__ import annotations

from finpanel.core.registry import SettingDescriptor, SettingsRegistry, settings_registry
from finpanel.modules.gdrive.service import (
    ACCOUNT_EMAIL,
    CLIENT_ID,
    CLIENT_SECRET,
    FOLDER_ID,
    FOLDER_NAME_KEY,
    GROUP,
    REFRESH_TOKEN,
    probe_gdrive,
    validate_client_id,
)

SETTINGS = (
    SettingDescriptor(
        CLIENT_ID,
        "string",
        label_key="settings.gdrive.client_id",
        group=GROUP,
        validator=validate_client_id,
    ),
    SettingDescriptor(
        CLIENT_SECRET,
        "string",
        is_secret=True,
        label_key="settings.gdrive.client_secret",
        group=GROUP,
    ),
    SettingDescriptor(REFRESH_TOKEN, "string", is_secret=True, group=GROUP, internal=True),
    SettingDescriptor(FOLDER_ID, "string", group=GROUP, internal=True),
    SettingDescriptor(FOLDER_NAME_KEY, "string", group=GROUP, internal=True),
    SettingDescriptor(ACCOUNT_EMAIL, "string", group=GROUP, internal=True),
)


def register(reg: SettingsRegistry = settings_registry) -> None:
    """Idempotent: the API and the worker both call it."""
    for desc in SETTINGS:
        if not reg.has(desc.key):
            reg.register(desc)
    reg.register_probe(GROUP, probe_gdrive)
