"""Push to your self-hosted ntfy (JSON publishing, so titles can contain accents and emoji)."""
from __future__ import annotations

from .. import config, db
from .http import NotConfigured, request

PROVIDER = "ntfy"


def configured() -> bool:
    return bool(config.NTFY_URL and config.NTFY_TOPIC)


async def send(title: str, message: str, tags: list[str] | None = None, priority: int = 3,
               click: str | None = None, actions: list[dict] | None = None) -> None:
    if not configured():
        raise NotConfigured(PROVIDER, "NTFY_URL / NTFY_TOPIC not set")
    body = {"topic": config.NTFY_TOPIC, "title": title[:250], "message": message[:3500] or title,
            "priority": max(1, min(5, int(priority)))}
    if tags:
        body["tags"] = tags
    if click:
        body["click"] = click
    if actions:  # buttons on the notification, e.g. {"action": "view", "label": "Tickets", "url": ...}
        body["actions"] = actions[:3]
    headers = {"Authorization": f"Bearer {config.NTFY_TOKEN}"} if config.NTFY_TOKEN else {}
    await request(PROVIDER, "POST", config.NTFY_URL, json=body, headers=headers, retries=2)
    db.add_usage(PROVIDER, 1, 0)
