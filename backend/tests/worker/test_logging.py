import logging
from collections.abc import Iterator

import pytest

from finpanel.worker.__main__ import configure_worker_logging


@pytest.fixture(autouse=True)
def _scheduler_logger_reset() -> Iterator[None]:
    yield
    logging.getLogger("apscheduler.executors").setLevel(logging.NOTSET)


def test_job_runs_are_not_logged_at_info_but_their_errors_are(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """watch_restore every 2 s and poll_queued every 10 s: ~100k INFO lines a day otherwise."""
    configure_worker_logging("INFO")
    executor = logging.getLogger("apscheduler.executors.default")
    executor.info('Running job "watch_restore (trigger: interval[0:00:02])"')
    executor.info('Job "watch_restore" executed successfully')
    executor.error('Job "poll_queued" raised an exception')
    logging.getLogger("finpanel.worker").info("worker started")
    err = capsys.readouterr().err
    assert "Running job" not in err and "executed successfully" not in err
    assert "raised an exception" in err and "worker started" in err


def test_debug_still_shows_every_run(capsys: pytest.CaptureFixture[str]) -> None:
    configure_worker_logging("DEBUG")
    logging.getLogger("apscheduler.executors.default").info("Running job")
    assert "Running job" in capsys.readouterr().err
