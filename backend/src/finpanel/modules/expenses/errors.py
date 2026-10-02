from finpanel.core.errors import AppError


class Unprocessable(AppError):  # noqa: N818
    status, type, title = 422, "unprocessable", "Unprocessable"
