#!/usr/bin/env python3
"""
Gemini Live API showcase server.
Serves the frontend and proxies Gemini Live WebSocket traffic so the
long-lived API key never leaves the backend.
"""

import asyncio
import contextlib
import mimetypes
import os
import secrets
import time
from collections import defaultdict, deque
from pathlib import Path
from urllib.parse import urlencode

from aiohttp import ClientSession, WSMsgType, web
from dotenv import load_dotenv

load_dotenv()

HTTP_HOST = os.environ.get("HTTP_HOST", "127.0.0.1")
HTTP_PORT = int(os.environ.get("HTTP_PORT", "8000"))
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY")
WS_PATH = "/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent"
UPSTREAM_HOST = "generativelanguage.googleapis.com"
UPSTREAM_WSS_BASE = f"wss://{UPSTREAM_HOST}{WS_PATH}"
TICKET_TTL_SECONDS = int(os.environ.get("WS_TICKET_TTL_SECONDS", "60"))
TICKET_RATE_WINDOW_SECONDS = int(os.environ.get("TICKET_RATE_WINDOW_SECONDS", "60"))
TICKET_RATE_LIMIT = int(os.environ.get("TICKET_RATE_LIMIT", "20"))
WS_RATE_WINDOW_SECONDS = int(os.environ.get("WS_RATE_WINDOW_SECONDS", "60"))
WS_RATE_LIMIT = int(os.environ.get("WS_RATE_LIMIT", "20"))
DEFAULT_ALLOWED_ORIGINS = "http://localhost:8000,http://127.0.0.1:8000"
ALLOWED_ORIGINS = {
    item.strip()
    for item in os.environ.get("ALLOWED_ORIGINS", DEFAULT_ALLOWED_ORIGINS).split(",")
    if item.strip()
}

if not GEMINI_API_KEY:
    raise RuntimeError("GEMINI_API_KEY is not set. Add it to .env")

FRONTEND_DIR = Path(__file__).resolve().parent / "frontend"

ticket_buckets = defaultdict(deque)
ws_buckets = defaultdict(deque)
ws_tickets = {}


def _get_client_ip(request):
    peer = request.transport.get_extra_info("peername")
    if isinstance(peer, tuple) and peer:
        return str(peer[0])
    return "unknown"


def _is_rate_limited(bucket, key, window_seconds, limit):
    now = time.time()
    q = bucket[key]
    cutoff = now - window_seconds
    while q and q[0] < cutoff:
        q.popleft()
    if len(q) >= limit:
        return True
    q.append(now)
    return False


def _is_origin_allowed(request):
    if not ALLOWED_ORIGINS:
        return True
    origin = request.headers.get("Origin", "")
    return origin in ALLOWED_ORIGINS


def _cleanup_expired_tickets():
    now = time.time()
    expired = [token for token, meta in ws_tickets.items() if meta["expires_at"] <= now]
    for token in expired:
        ws_tickets.pop(token, None)


@web.middleware
async def security_headers_middleware(request, handler):
    response = await handler(request)
    if not response.prepared:
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
    return response


async def get_ws_ticket(request):
    """Issue a short-lived one-time ticket for backend WebSocket upgrade."""
    if not _is_origin_allowed(request):
        return web.json_response({"error": "Origin not allowed"}, status=403)

    client_ip = _get_client_ip(request)
    if _is_rate_limited(
        ticket_buckets, client_ip, TICKET_RATE_WINDOW_SECONDS, TICKET_RATE_LIMIT
    ):
        return web.json_response({"error": "Rate limit exceeded"}, status=429)

    _cleanup_expired_tickets()
    token = secrets.token_urlsafe(32)
    ws_tickets[token] = {
        "expires_at": time.time() + TICKET_TTL_SECONDS,
        "ip": client_ip,
        "origin": request.headers.get("Origin", ""),
        "used": False,
    }
    return web.json_response({"ticket": token, "expires_in_seconds": TICKET_TTL_SECONDS})


def _validate_and_consume_ticket(request):
    _cleanup_expired_tickets()
    token = request.query.get("ticket", "")
    if not token:
        return None, "Missing ticket"
    meta = ws_tickets.get(token)
    if not meta:
        return None, "Invalid ticket"
    if meta["used"]:
        return None, "Ticket already used"

    client_ip = _get_client_ip(request)
    origin = request.headers.get("Origin", "")
    if meta["ip"] != client_ip or meta["origin"] != origin:
        return None, "Ticket context mismatch"

    if meta["expires_at"] <= time.time():
        ws_tickets.pop(token, None)
        return None, "Ticket expired"

    meta["used"] = True
    return token, None


async def live_websocket_proxy(request):
    """Proxy browser WebSocket traffic to Gemini Live API over backend."""
    if not _is_origin_allowed(request):
        return web.Response(text="Forbidden", status=403)

    client_ip = _get_client_ip(request)
    if _is_rate_limited(ws_buckets, client_ip, WS_RATE_WINDOW_SECONDS, WS_RATE_LIMIT):
        return web.Response(text="Too Many Requests", status=429)

    ticket, error = _validate_and_consume_ticket(request)
    if error:
        return web.Response(text=error, status=401)

    client_ws = web.WebSocketResponse(heartbeat=30)
    await client_ws.prepare(request)

    upstream_url = f"{UPSTREAM_WSS_BASE}?{urlencode({'key': GEMINI_API_KEY})}"
    timeout = 30

    try:
        async with ClientSession() as session:
            async with session.ws_connect(
                upstream_url, heartbeat=30, timeout=timeout, max_msg_size=10 * 1024 * 1024
            ) as upstream_ws:
                async def client_to_upstream():
                    async for msg in client_ws:
                        if msg.type == WSMsgType.TEXT:
                            await upstream_ws.send_str(msg.data)
                        elif msg.type == WSMsgType.BINARY:
                            await upstream_ws.send_bytes(msg.data)
                        elif msg.type == WSMsgType.CLOSE:
                            await upstream_ws.close()
                            break
                        elif msg.type == WSMsgType.ERROR:
                            break

                async def upstream_to_client():
                    async for msg in upstream_ws:
                        if msg.type == WSMsgType.TEXT:
                            await client_ws.send_str(msg.data)
                        elif msg.type == WSMsgType.BINARY:
                            await client_ws.send_bytes(msg.data)
                        elif msg.type == WSMsgType.CLOSE:
                            await client_ws.close()
                            break
                        elif msg.type == WSMsgType.ERROR:
                            break

                relay_tasks = [
                    asyncio.create_task(client_to_upstream()),
                    asyncio.create_task(upstream_to_client()),
                ]
                done, pending = await asyncio.wait(
                    relay_tasks, return_when=asyncio.FIRST_COMPLETED
                )
                for task in pending:
                    task.cancel()
                for task in done:
                    with contextlib.suppress(Exception):
                        task.result()
    finally:
        ws_tickets.pop(ticket, None)
        if not client_ws.closed:
            await client_ws.close()

    return client_ws


async def serve_static(request):
    """Serve files from the frontend/ directory."""
    path = request.match_info.get("path", "index.html") or "index.html"
    relative_path = path.lstrip("/")
    candidate = (FRONTEND_DIR / relative_path).resolve()
    frontend_root = FRONTEND_DIR.resolve()
    if os.path.commonpath([str(frontend_root), str(candidate)]) != str(frontend_root):
        return web.Response(text="Forbidden", status=403)

    if not candidate.is_file():
        # Fall back to index.html for SPA-style routing
        candidate = frontend_root / "index.html"

    content_type, _ = mimetypes.guess_type(str(candidate))
    content_type = content_type or "application/octet-stream"

    with open(candidate, "rb") as f:
        data = f.read()
    return web.Response(body=data, content_type=content_type)


async def main():
    app = web.Application(middlewares=[security_headers_middleware])
    app.router.add_post("/api/ws-ticket", get_ws_ticket)
    app.router.add_get("/ws/live", live_websocket_proxy)
    app.router.add_get("/", serve_static)
    app.router.add_get("/{path:.*}", serve_static)

    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, HTTP_HOST, HTTP_PORT)
    await site.start()
    print(f"Server running at http://{HTTP_HOST}:{HTTP_PORT}")
    print(f"Allowed origins: {', '.join(sorted(ALLOWED_ORIGINS))}")

    while True:
        await asyncio.sleep(3600)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nServer stopped")
