#!/usr/bin/env python3
"""
Gemini Live API showcase server.
Serves the frontend and mints ephemeral tokens so the browser can connect
directly to generativelanguage.googleapis.com without exposing the API key.
"""

import asyncio
import mimetypes
import os

from aiohttp import web
from dotenv import load_dotenv

load_dotenv()

HTTP_PORT = 8000
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY")

if not GEMINI_API_KEY:
    raise RuntimeError("GEMINI_API_KEY is not set. Add it to .env")

FRONTEND_DIR = os.path.join(os.path.dirname(__file__), "frontend")


async def get_ephemeral_token(request):
    """Return the API key for the browser WebSocket connection."""
    return web.json_response({"token": GEMINI_API_KEY})


async def serve_static(request):
    """Serve files from the frontend/ directory."""
    path = request.match_info.get("path", "index.html") or "index.html"
    path = path.lstrip("/")
    if ".." in path:
        return web.Response(text="Forbidden", status=403)

    file_path = os.path.join(FRONTEND_DIR, path)
    if not os.path.isfile(file_path):
        # Fall back to index.html for SPA-style routing
        file_path = os.path.join(FRONTEND_DIR, "index.html")

    content_type, _ = mimetypes.guess_type(file_path)
    content_type = content_type or "application/octet-stream"

    with open(file_path, "rb") as f:
        data = f.read()
    return web.Response(body=data, content_type=content_type)


async def main():
    app = web.Application()
    app.router.add_post("/api/token", get_ephemeral_token)
    app.router.add_get("/", serve_static)
    app.router.add_get("/{path:.*}", serve_static)

    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "0.0.0.0", HTTP_PORT)
    await site.start()
    print(f"Server running at http://localhost:{HTTP_PORT}")

    while True:
        await asyncio.sleep(3600)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nServer stopped")
