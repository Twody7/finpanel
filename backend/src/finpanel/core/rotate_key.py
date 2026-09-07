from __future__ import annotations

import argparse
import asyncio
import base64

from finpanel.core.config import get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.modules.settings.service import rotate_master_key


async def _main(old: str, new: str) -> None:
    engine = make_engine(get_settings().database_url.get_secret_value())
    async with make_session_factory(engine)() as session:
        await rotate_master_key(session, base64.b64decode(old), base64.b64decode(new))
        await session.commit()
    await engine.dispose()
    print("data key re-wrapped; update FINPANEL_MASTER_KEY to the new value and restart")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--old", required=True)
    p.add_argument("--new", required=True)
    a = p.parse_args()
    asyncio.run(_main(a.old, a.new))
