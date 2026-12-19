"""Run in the pinned Joinly container with --network none and /profile on tmpfs."""
import asyncio
import os
import time
from unittest.mock import AsyncMock, patch
from urllib.parse import quote

from joinly.providers.browser.browser_session import BrowserSession
from joinly.providers.browser.devices.virtual_display import VirtualDisplay

import account
import worker


async def test():
    account.PROFILE.mkdir()
    account.use_profile()
    env = os.environ.copy()
    async with VirtualDisplay(env=env):
        async with BrowserSession(env=env) as browser:
            await browser._pw_context.add_cookies([dict(
                name="test", value="fake", url="https://example.org", expires=time.time() + 3600,
            )])
            await asyncio.sleep(1)
        async with BrowserSession(env=env) as browser:
            assert any(c["name"] == "test" for c in await browser._pw_context.cookies())
            page = await browser.get_page()
            events = []
            with patch.object(worker, "emit", events.append), patch.dict(os.environ, FEWZEN_PROFILE="1"):
                for form in ["<button>Join now</button>", '<input placeholder="Your name"><button>Ask to join</button>',
                             '<input type="email">', "<h1>You can’t join this video call</h1>"]:
                    try:
                        await worker.join_google_meet(AsyncMock(), page, "data:text/html;charset=utf-8," + quote(form), "Fewzen")
                    except RuntimeError:
                        assert events[-1] in ("blocked", "loginRequired")
            assert events == ["clicked", "waiting", "loginRequired", "loginRequired", "blocked"], events
            print("Profile reuse, signed-in join, expired login and refused access passed.")


if __name__ == "__main__":
    asyncio.run(test())
