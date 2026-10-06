from finpanel.core.errors import AppError, Conflict


class Unprocessable(AppError):  # noqa: N818
    status, type, title = 422, "unprocessable", "Unprocessable"


class PreviousMonthOpen(Conflict):  # noqa: N818
    """Confirming a month while the one before isn't closed: the page asks, then retries."""

    type, title = "previous-month-open", "Previous month open"
