from finpanel.core.errors import AppError, BadGateway


class Unprocessable(AppError):  # noqa: N818
    status, type, title = 422, "unprocessable", "Unprocessable"


class SearchKeyRefused(BadGateway):
    """The search service turned the household's API key down: the page sends people to fix it."""

    type = "search-key-refused"
