import asyncio
import json
import logging

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from services import events

logger = logging.getLogger(__name__)
router = APIRouter()

@router.get("/stream")
async def stream_events():
    """App-wide SSE endpoint for global events."""
    queue: asyncio.Queue = asyncio.Queue()
    events.register_queue(queue)
    logger.info(f"Global SSE client connected. Total clients: {len(events._event_queues)}")

    async def generate():
        try:
            yield f"data: {json.dumps({'type': 'connected'})}\n\n"
            while True:
                try:
                    update = await asyncio.wait_for(queue.get(), timeout=30.0)
                    yield f"data: {json.dumps(update)}\n\n"
                except asyncio.TimeoutError:
                    yield f"data: {json.dumps({'type': 'heartbeat'})}\n\n"
        finally:
            events.unregister_queue(queue)
            logger.info(f"Global SSE client disconnected. Total clients: {len(events._event_queues)}")

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )
