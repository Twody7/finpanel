from __future__ import annotations

import subprocess
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[2]


def test_the_worker_entrypoint_registers_settings_descriptors() -> None:
    """The worker never imports finpanel.main, so it must register descriptors itself.

    Run in a subprocess on purpose: this test process has already imported finpanel.main
    (pytest collection pulls it in via the app fixtures), which populates the registry -
    which is precisely why this bug went unnoticed in-process.
    """
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import settings_registry; "
        "register_registries(); "
        "print(len(settings_registry.all()))"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    assert int(result.stdout.strip()) > 0


def test_the_worker_entrypoint_registers_the_enable_banking_app_id_setting() -> None:
    """The exact lookup that broke bank sync: `SettingsService.get` calls `registry.get()`.

    Without registration this raised KeyError instead of returning None for an unset key,
    which escaped the job handler and failed every scheduled sync run.
    """
    code = (
        "from finpanel.worker.__main__ import register_registries; "
        "from finpanel.core.registry import settings_registry; "
        "register_registries(); "
        "settings_registry.get('enable_banking.app_id'); "
        "print('ok')"
    )
    # S603: the command is a literal defined just above and this interpreter's own path.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=True,
        cwd=BACKEND_DIR,
    )
    assert result.stdout.strip() == "ok"
