# Security Fixes - 2026-03-31

## Scope

This document describes the security hardening applied after the `server.py` audit, focused on:

- Secret exposure
- Unsafe token/websocket handling
- Path traversal controls for static file serving

## What Was Fixed

### 1) Removed API key exposure to the browser

Previous behavior returned `GEMINI_API_KEY` from an HTTP endpoint and the browser used it directly in the Gemini WebSocket URL.

New behavior:

- Added `POST /api/ws-ticket` to issue a short-lived, one-time ticket.
- Added `GET /ws/live?ticket=...` as a backend WebSocket gateway.
- Browser now connects only to the local backend gateway.
- Backend connects to Gemini with the long-lived API key server-side.

Result: the long-lived API key no longer leaves backend memory.

### 2) Hardened websocket/session handling

Added controls to `server.py`:

- One-time ticket semantics (`used` flag).
- Ticket expiration (`WS_TICKET_TTL_SECONDS`, default 60s).
- Ticket context binding (client IP + Origin header).
- Per-IP rate limiting for:
  - ticket issuance (`TICKET_RATE_LIMIT`, `TICKET_RATE_WINDOW_SECONDS`)
  - websocket upgrades (`WS_RATE_LIMIT`, `WS_RATE_WINDOW_SECONDS`)
- Origin allowlist (`ALLOWED_ORIGINS`).

### 3) Reduced network exposure by default

Server bind host now defaults to:

- `HTTP_HOST=127.0.0.1`

instead of binding to all interfaces.

### 4) Replaced brittle static path checks

Static file serving now validates canonical paths using `Path.resolve()` and `os.path.commonpath(...)` to enforce frontend-root containment, replacing the previous substring check for `".."`.

### 5) Added response hardening headers

Middleware now sets security headers on non-prepared HTTP responses:

- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`
- `Cross-Origin-Resource-Policy: same-origin`
- `Cache-Control: no-store` for `/api/*`

## Frontend Changes

`frontend/gemini-live.js` now:

- Requests `POST /api/ws-ticket`
- Opens websocket to `/ws/live?ticket=...`
- No longer constructs Gemini URL with `?key=<token>`

## Environment Variables Added

- `HTTP_HOST` (default `127.0.0.1`)
- `HTTP_PORT` (default `8000`)
- `ALLOWED_ORIGINS` (comma-separated)
- `WS_TICKET_TTL_SECONDS` (default `60`)
- `TICKET_RATE_WINDOW_SECONDS` (default `60`)
- `TICKET_RATE_LIMIT` (default `20`)
- `WS_RATE_WINDOW_SECONDS` (default `60`)
- `WS_RATE_LIMIT` (default `20`)

## Remaining Operational Action

The existing `GEMINI_API_KEY` should still be rotated, because it was previously exposed by older endpoint behavior before these fixes were applied.

