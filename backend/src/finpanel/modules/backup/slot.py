"""The one restore an api process runs at a time.

The pre-body guard (`guard.py`) takes the slot before a restore request's body is read, so a
second request is refused before it uploads anything. The route hands the slot to the restore's
own task, which gives it back when it ends; a request that never got that far gives it back on
its way out. `/setup/bootstrap` refuses while it is held. The engine keeps its own lock
(`restore._LOCK`) as well."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Ticket:
    # Set once the restore's task owns the slot: from then on the task gives it back.
    handed_over: bool = False


class RestoreSlot:
    def __init__(self) -> None:
        self._held: Ticket | None = None

    def busy(self) -> bool:
        return self._held is not None

    def take(self) -> Ticket | None:
        """The slot, or None while a restore holds it. No await: two requests can't both get it."""
        if self._held is not None:
            return None
        self._held = Ticket()
        return self._held

    def release(self, ticket: Ticket) -> None:
        if self._held is ticket:
            self._held = None


SLOT = RestoreSlot()
