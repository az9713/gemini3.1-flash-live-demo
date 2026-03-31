# Security Audit Report (`server.py`)

Date: 2026-03-31  
Scope: `server.py` (excluding `.venv` and `ai_docs`)

## Executive Summary

The server currently leaks a long-lived API key via `/api/token` and exposes that endpoint without authentication while listening on all interfaces. This is the most critical issue and should be fixed immediately.

## Findings

### 1) High - Long-lived secret exposed as "ephemeral token"

- File: `server.py:26`, `server.py:28`
- Evidence: `get_ephemeral_token` returns `{"token": GEMINI_API_KEY}` directly.
- Risk: The browser/client (and any caller to this endpoint) receives the permanent API key, enabling unauthorized use and abuse.
- Recommendation: Never return the long-lived API key to clients. Implement true server-side ephemeral token minting with short TTL and scope limits.

### 2) High - Unauthenticated token endpoint + broad network exposure

- File: `server.py:53`, `server.py:59`
- Evidence: `/api/token` has no authentication or origin validation, and server binds to `0.0.0.0`.
- Risk: Any reachable host can request secrets/tokens from this endpoint.
- Recommendation:
  - Require authentication/authorization before token issuance.
  - Add strict origin checks and rate limiting.
  - For local development, bind to `127.0.0.1` by default.

### 3) Medium - Static file path validation is brittle

- File: `server.py:35`, `server.py:38`
- Evidence: Path traversal prevention relies on substring check (`".." in path`).
- Risk: String checks are not a robust filesystem boundary control.
- Recommendation: Use canonical path checks (`os.path.normpath` and `os.path.commonpath`) to guarantee resolved paths stay under `FRONTEND_DIR`.

### 4) Medium - Missing websocket/session token hardening

- File: `server.py:26`
- Evidence: Issued token has no per-session binding, signed claims, one-time use, nonce, or replay defenses.
- Risk: Captured tokens can be replayed or reused beyond intended context.
- Recommendation: Use short-lived signed tokens with context binding (origin/session/IP as appropriate), one-time use where possible, and server-side validation.

### 5) High (Operational) - Real API key present in `.env`

- File: `.env`
- Evidence: `GEMINI_API_KEY` has a real value.
- Risk: Given Finding #1, this key should be treated as exposed if the endpoint was reachable.
- Recommendation: Rotate the key immediately, replace in local secret storage, and confirm no historical logs/artifacts exposed it.

## Injection Risk Assessment

No direct code injection primitives were found in `server.py`:

- No `eval`, `exec`, or shell execution paths.
- No `subprocess` usage.
- No deserialization primitives like unsafe `pickle`/`yaml.load`.

Residual note: file serving logic still needs canonical path checks (Finding #3).

## Priority Remediation Plan

1. Remove API key exposure: replace `/api/token` with true ephemeral token minting.
2. Restrict access controls: auth + origin checks + rate limiting.
3. Reduce network exposure: localhost bind for development.
4. Harden path handling for static files.
5. Rotate current `GEMINI_API_KEY`.

