#!/usr/bin/env python3
"""
Gemini Live API showcase server.
Serves the frontend and mints ephemeral tokens so the browser can connect
directly to generativelanguage.googleapis.com without exposing the API key.
"""

import asyncio
import datetime
import mimetypes
import os

from aiohttp import web
from dotenv import load_dotenv
from google import genai

load_dotenv()

HTTP_PORT = 8000
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY")

if not GEMINI_API_KEY:
    raise RuntimeError("GEMINI_API_KEY is not set. Add it to .env")

genai_client = genai.Client(
    api_key=GEMINI_API_KEY,
    http_options={"api_version": "v1alpha"},
)

FRONTEND_DIR = os.path.join(os.path.dirname(__file__), "frontend")


async def get_ephemeral_token(request):
    """Mint a short-lived token for the browser WebSocket connection."""
    try:
        now = datetime.datetime.now(tz=datetime.timezone.utc)
        expire_time = now + datetime.timedelta(minutes=30)
        new_session_expire = now + datetime.timedelta(minutes=1)

        token = genai_client.auth_tokens.create(
            config={
                "uses": 1,
                "expire_time": expire_time.isoformat(),
                "new_session_expire_time": new_session_expire.isoformat(),
                "http_options": {"api_version": "v1alpha"},
            }
        )
        return web.json_response({
            "token": token.name,
            "expires_at": expire_time.isoformat(),
        })
    except Exception as exc:
        print(f"[token] error: {exc}")
        return web.json_response({"error": str(exc)}, status=500)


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
