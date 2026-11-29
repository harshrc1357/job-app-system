import asyncio
import logging
from typing import Set

logger = logging.getLogger(__name__)

_event_queues: Set[asyncio.Queue] = set()

async def broadcast_event(event_type: str, data: dict = None):
    if data is None:
        data = {}
    message = {"type": event_type, "data": data}
    for q in list(_event_queues):
        try:
            q.put_nowait(message)
        except asyncio.QueueFull:
            pass

def register_queue(q: asyncio.Queue):
    _event_queues.add(q)

def unregister_queue(q: asyncio.Queue):
    _event_queues.discard(q)
