# Gemini Live Audio + Video Showcase Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a single-page web app that streams live microphone audio + webcam/screen video to `gemini-3.1-flash-live-preview` and plays Gemini's spoken responses in real time.

**Architecture:** Python `aiohttp` backend generates short-lived ephemeral tokens from `GEMINI_API_KEY` via the Google GenAI SDK. The browser fetches a token then opens a WebSocket **directly** to `generativelanguage.googleapis.com` (client-to-server, lowest latency). Audio is captured via `AudioWorklet` at 16 kHz PCM16 and streamed; webcam/screen frames are captured at 1 FPS as JPEG and streamed. Gemini's 24 kHz PCM16 audio response is queued through a playback `AudioWorklet`.

**Tech Stack:** Python 3.11+, `aiohttp`, `google-genai`, `python-dotenv`; vanilla JS (ES modules), Web Audio API `AudioWorklet`, WebSocket API, `getUserMedia` / `getDisplayMedia`; no build step.

---

## File Structure

```
gemini3.1_flash_live_nate_herk/
├── server.py
├── .env                          ← you create this (not committed)
├── .env.example
├── requirements.txt
├── docs/plans/
│   └── 2026-03-28-gemini-live-audio-video.md
└── frontend/
    ├── index.html
    ├── style.css
    ├── app.js
    ├── gemini-live.js
    ├── media-utils.js
    └── audio-processors/
        ├── capture.worklet.js
        └── playback.worklet.js
```

---

## Task 1: Project Setup

**Files:**
- Create: `requirements.txt`
- Create: `.env.example`
- Create: `.env`

**Step 1: Create `requirements.txt`**

```
aiohttp==3.9.5
google-genai>=1.9.0
python-dotenv==1.0.1
```

**Step 2: Create `.env.example`**

```
GEMINI_API_KEY=your_api_key_here
```

**Step 3: Create `.env` with your real API key**

```
GEMINI_API_KEY=<paste your Gemini API key here>
```

**Step 4: Create and activate a virtual environment, install deps**

```bash
cd C:/Users/simon/Downloads/gemini3.1_flash_live_nate_herk
python -m venv .venv
source .venv/Scripts/activate   # Windows Git Bash
pip install -r requirements.txt
```

Expected: packages install without errors; `google-genai` and `aiohttp` both listed.

**Step 5: Verify install**

```bash
python -c "from google import genai; import aiohttp; print('OK')"
```

Expected output: `OK`

**Step 6: Commit**

```bash
git add requirements.txt .env.example
git commit -m "feat: add project dependencies"
```

---

## Task 2: Python Backend Server

**Files:**
- Create: `server.py`

**What it does:**
- `POST /api/token` — uses `GEMINI_API_KEY` to mint a 30-minute ephemeral token via the GenAI SDK; returns `{ token, expires_at }`.
- `GET /` and `GET /{path}` — serves static files from `frontend/`.

**Step 1: Create `server.py`**

```python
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
    print(f"✓  Server running → http://localhost:{HTTP_PORT}")

    while True:
        await asyncio.sleep(3600)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nServer stopped")
```

**Step 2: Create the `frontend/` directory (it needs to exist before the server serves it)**

```bash
mkdir -p frontend/audio-processors
```

**Step 3: Smoke-test the server (will 404 on `/` until frontend is added — that's fine)**

```bash
python server.py &
curl -s -o /dev/null -w "%{http_code}" http://localhost:8000/api/token -X POST
# Expected: 200
kill %1
```

**Step 4: Commit**

```bash
git add server.py
git commit -m "feat: add aiohttp server with ephemeral token endpoint"
```

---

## Task 3: Audio Worklets

**Files:**
- Create: `frontend/audio-processors/capture.worklet.js`
- Create: `frontend/audio-processors/playback.worklet.js`

These run in a dedicated audio thread inside the browser. They cannot import ES modules — they are loaded via `audioContext.audioWorklet.addModule()`.

**Step 1: Create `frontend/audio-processors/capture.worklet.js`**

Receives raw float32 samples from the mic and posts them to the main thread for conversion and streaming.

```javascript
/**
 * capture.worklet.js
 * Runs in the AudioWorklet thread. Receives microphone float32 samples
 * and forwards them to the main thread via port messages.
 */
class AudioCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      // Clone the Float32Array — the buffer is recycled after process() returns
      const samples = new Float32Array(input[0]);
      this.port.postMessage({ type: "audio", data: samples });
    }
    return true; // keep alive
  }
}

registerProcessor("audio-capture-processor", AudioCaptureProcessor);
```

**Step 2: Create `frontend/audio-processors/playback.worklet.js`**

Buffers incoming Int16 PCM data (sent from the main thread) and outputs float32 samples to the speakers.

```javascript
/**
 * playback.worklet.js
 * Runs in the AudioWorklet thread. Accepts Int16 PCM data via port messages,
 * converts to float32, and drains the buffer into the output each quantum.
 */
class PCMPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = []; // flat array of float32 samples

    this.port.onmessage = (event) => {
      if (event.data === "interrupt") {
        this._buffer = [];
        return;
      }
      // event.data is Float32Array already converted on main thread
      const samples = event.data;
      for (let i = 0; i < samples.length; i++) {
        this._buffer.push(samples[i]);
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0][0]; // mono
    for (let i = 0; i < output.length; i++) {
      output[i] = this._buffer.length > 0 ? this._buffer.shift() : 0;
    }
    return true;
  }
}

registerProcessor("pcm-playback-processor", PCMPlaybackProcessor);
```

**Step 3: Commit**

```bash
git add frontend/audio-processors/
git commit -m "feat: add AudioWorklet processors for mic capture and PCM playback"
```

---

## Task 4: Media Utilities

**Files:**
- Create: `frontend/media-utils.js`

Contains four classes: `AudioStreamer`, `VideoStreamer`, `ScreenCapture`, `AudioPlayer`.

**Step 1: Create `frontend/media-utils.js`**

```javascript
/**
 * media-utils.js
 * Audio and video streaming helpers for the Gemini Live API.
 *
 * Classes:
 *   AudioStreamer   — mic → 16kHz PCM16 → base64 → Gemini
 *   VideoStreamer   — webcam → JPEG @ 1fps → base64 → Gemini
 *   ScreenCapture  — screen → JPEG @ 1fps → base64 → Gemini
 *   AudioPlayer    — Gemini PCM24kHz → speakers
 */

// ─── AudioStreamer ────────────────────────────────────────────────────────────

export class AudioStreamer {
  constructor(onAudioChunk) {
    this._onAudioChunk = onAudioChunk; // callback(base64String)
    this._audioContext = null;
    this._workletNode = null;
    this._mediaStream = null;
    this._running = false;
  }

  async start(deviceId = null) {
    const constraints = {
      audio: {
        sampleRate: 16000,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    };

    this._mediaStream = await navigator.mediaDevices.getUserMedia(constraints);

    this._audioContext = new AudioContext({ sampleRate: 16000 });
    await this._audioContext.audioWorklet.addModule(
      "audio-processors/capture.worklet.js"
    );

    this._workletNode = new AudioWorkletNode(
      this._audioContext,
      "audio-capture-processor"
    );

    this._workletNode.port.onmessage = (event) => {
      if (!this._running) return;
      if (event.data.type !== "audio") return;

      const float32 = event.data.data;
      // Convert float32 → int16 PCM
      const int16 = new Int16Array(float32.length);
      for (let i = 0; i < float32.length; i++) {
        int16[i] = Math.max(-32768, Math.min(32767, float32[i] * 32768));
      }
      // base64 encode
      const bytes = new Uint8Array(int16.buffer);
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      this._onAudioChunk(btoa(binary));
    };

    const source = this._audioContext.createMediaStreamSource(
      this._mediaStream
    );
    source.connect(this._workletNode);
    this._running = true;
  }

  stop() {
    this._running = false;
    this._workletNode?.disconnect();
    this._workletNode?.port.close();
    this._workletNode = null;
    this._audioContext?.close();
    this._audioContext = null;
    this._mediaStream?.getTracks().forEach((t) => t.stop());
    this._mediaStream = null;
  }
}

// ─── BaseVideoCapture ─────────────────────────────────────────────────────────

class BaseVideoCapture {
  constructor(onFrame) {
    this._onFrame = onFrame; // callback(base64String)
    this._video = null;
    this._canvas = null;
    this._ctx = null;
    this._mediaStream = null;
    this._interval = null;
    this._running = false;
    this._fps = 1;
    this._quality = 0.8;
    this._width = 640;
    this._height = 480;
  }

  _setup(width, height) {
    this._width = width;
    this._height = height;
    this._video = document.createElement("video");
    this._video.srcObject = this._mediaStream;
    this._video.autoplay = true;
    this._video.playsInline = true;
    this._video.muted = true;
    this._canvas = document.createElement("canvas");
    this._canvas.width = width;
    this._canvas.height = height;
    this._ctx = this._canvas.getContext("2d");
  }

  async _waitReady() {
    await new Promise((resolve) => {
      this._video.onloadedmetadata = resolve;
    });
    await this._video.play();
  }

  _startCapturing() {
    this._interval = setInterval(() => {
      if (!this._running) return;
      this._ctx.drawImage(this._video, 0, 0, this._width, this._height);
      this._canvas.toBlob(
        (blob) => {
          if (!blob || !this._running) return;
          const reader = new FileReader();
          reader.onloadend = () => {
            const base64 = reader.result.split(",")[1];
            this._onFrame(base64);
          };
          reader.readAsDataURL(blob);
        },
        "image/jpeg",
        this._quality
      );
    }, 1000 / this._fps);
  }

  /** Returns the hidden <video> element so the UI can display the preview. */
  getVideoElement() {
    return this._video;
  }

  stop() {
    this._running = false;
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
    this._mediaStream?.getTracks().forEach((t) => t.stop());
    this._mediaStream = null;
    if (this._video) {
      this._video.srcObject = null;
      this._video = null;
    }
    this._canvas = null;
    this._ctx = null;
  }
}

// ─── VideoStreamer ────────────────────────────────────────────────────────────

export class VideoStreamer extends BaseVideoCapture {
  async start({ fps = 1, width = 640, height = 480, quality = 0.8, deviceId = null } = {}) {
    this._fps = fps;
    this._quality = quality;

    const videoConstraints = {
      width: { ideal: width },
      height: { ideal: height },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "user" }),
    };

    this._mediaStream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
    });
    this._setup(width, height);
    await this._waitReady();
    this._running = true;
    this._startCapturing();
    return this._video;
  }
}

// ─── ScreenCapture ────────────────────────────────────────────────────────────

export class ScreenCapture extends BaseVideoCapture {
  async start({ fps = 1, width = 1280, height = 720, quality = 0.7 } = {}) {
    this._fps = fps;
    this._quality = quality;

    this._mediaStream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: width }, height: { ideal: height } },
      audio: false,
    });
    this._setup(width, height);
    await this._waitReady();
    this._running = true;
    this._startCapturing();

    // Auto-stop when user hits "Stop sharing" in the browser UI
    this._mediaStream.getVideoTracks()[0].onended = () => this.stop();
    return this._video;
  }
}

// ─── AudioPlayer ─────────────────────────────────────────────────────────────

export class AudioPlayer {
  constructor() {
    this._audioContext = null;
    this._workletNode = null;
    this._gainNode = null;
    this._ready = false;
  }

  async init() {
    if (this._ready) return;
    this._audioContext = new AudioContext({ sampleRate: 24000 });
    await this._audioContext.audioWorklet.addModule(
      "audio-processors/playback.worklet.js"
    );
    this._workletNode = new AudioWorkletNode(
      this._audioContext,
      "pcm-playback-processor"
    );
    this._gainNode = this._audioContext.createGain();
    this._workletNode.connect(this._gainNode);
    this._gainNode.connect(this._audioContext.destination);
    this._ready = true;
  }

  async play(base64Audio) {
    if (!this._ready) await this.init();
    if (this._audioContext.state === "suspended") {
      await this._audioContext.resume();
    }
    // Decode base64 → Int16 → Float32
    const binary = atob(base64Audio);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;
    this._workletNode.port.postMessage(float32);
  }

  interrupt() {
    this._workletNode?.port.postMessage("interrupt");
  }

  destroy() {
    this._audioContext?.close();
    this._audioContext = null;
    this._ready = false;
  }
}
```

**Step 2: Commit**

```bash
git add frontend/media-utils.js
git commit -m "feat: add AudioStreamer, VideoStreamer, ScreenCapture, AudioPlayer"
```

---

## Task 5: Gemini Live WebSocket Client

**Files:**
- Create: `frontend/gemini-live.js`

Manages the raw WebSocket to `generativelanguage.googleapis.com`, sends setup, audio, and video messages, and fires callbacks for incoming audio/transcript/status events.

**Step 1: Create `frontend/gemini-live.js`**

```javascript
/**
 * gemini-live.js
 * WebSocket client for the Gemini Live API (ephemeral-token approach).
 *
 * Usage:
 *   const client = new GeminiLiveClient({ onAudio, onTranscript, onStatus, onError });
 *   await client.connect();
 *   client.sendAudio(base64);
 *   client.sendImage(base64);
 *   client.disconnect();
 */

const WS_BASE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent";

const MODEL = "models/gemini-3.1-flash-live-preview";

const SYSTEM_PROMPT =
  "You are a helpful, friendly AI assistant. " +
  "Keep responses concise and conversational. " +
  "You can see the user's camera or screen via real-time image frames — " +
  "use what you see to give relevant, helpful answers.";

export class GeminiLiveClient {
  /**
   * @param {object} callbacks
   * @param {(base64: string) => void} callbacks.onAudio   — PCM24kHz chunk from Gemini
   * @param {(role: 'user'|'model', text: string) => void} callbacks.onTranscript
   * @param {(status: string) => void} callbacks.onStatus
   * @param {(err: string) => void} callbacks.onError
   */
  constructor({ onAudio, onTranscript, onStatus, onError }) {
    this._onAudio = onAudio;
    this._onTranscript = onTranscript;
    this._onStatus = onStatus;
    this._onError = onError;
    this._ws = null;
    this.connected = false;
  }

  /** Fetch ephemeral token from our backend, then open WebSocket. */
  async connect() {
    this._onStatus("Fetching token…");
    let token;
    try {
      const res = await fetch("/api/token", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      token = data.token;
    } catch (err) {
      this._onError(`Token error: ${err.message}`);
      return;
    }

    this._onStatus("Connecting to Gemini…");
    const url = `${WS_BASE}?key=${encodeURIComponent(token)}`;
    this._ws = new WebSocket(url);

    this._ws.onopen = () => {
      this._sendSetup();
    };

    this._ws.onmessage = (event) => {
      this._handleMessage(event.data);
    };

    this._ws.onerror = (event) => {
      this._onError("WebSocket error");
      this.connected = false;
    };

    this._ws.onclose = (event) => {
      this.connected = false;
      this._onStatus(`Disconnected (${event.code})`);
    };
  }

  disconnect() {
    this._ws?.close();
    this._ws = null;
    this.connected = false;
  }

  sendAudio(base64) {
    if (!this.connected) return;
    this._send({
      realtimeInput: {
        mediaChunks: [{ mimeType: "audio/pcm;rate=16000", data: base64 }],
      },
    });
  }

  sendImage(base64) {
    if (!this.connected) return;
    this._send({
      realtimeInput: {
        mediaChunks: [{ mimeType: "image/jpeg", data: base64 }],
      },
    });
  }

  // ─── Private ───────────────────────────────────────────────────────────────

  _sendSetup() {
    this._send({
      setup: {
        model: MODEL,
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: "Aoede" },
            },
          },
        },
        systemInstruction: {
          parts: [{ text: SYSTEM_PROMPT }],
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
    });
  }

  _send(obj) {
    if (this._ws?.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify(obj));
    }
  }

  _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    // Setup acknowledged
    if (msg.setupComplete !== undefined) {
      this.connected = true;
      this._onStatus("Connected — start talking!");
      return;
    }

    const sc = msg.serverContent;
    if (!sc) return;

    // Audio / text parts from model turn
    if (sc.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData?.mimeType?.startsWith("audio/pcm")) {
          this._onAudio(part.inlineData.data);
        }
        if (part.text) {
          this._onTranscript("model", part.text);
        }
      }
    }

    // Transcriptions
    if (sc.inputTranscription?.text) {
      this._onTranscript("user", sc.inputTranscription.text);
    }
    if (sc.outputTranscription?.text) {
      this._onTranscript("model", sc.outputTranscription.text);
    }
  }
}
```

**Step 2: Commit**

```bash
git add frontend/gemini-live.js
git commit -m "feat: add GeminiLiveClient WebSocket wrapper"
```

---

## Task 6: Frontend HTML + CSS

**Files:**
- Create: `frontend/index.html`
- Create: `frontend/style.css`

**Step 1: Create `frontend/index.html`**

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Gemini Live — Audio + Video</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <div class="app">

    <!-- Header -->
    <header>
      <div class="logo">
        <span class="gem">✦</span>
        <span>Gemini Live</span>
      </div>
      <div id="status-badge" class="badge badge--idle">Idle</div>
    </header>

    <!-- Main layout -->
    <main>

      <!-- Video preview pane -->
      <section class="video-pane">
        <div id="video-container" class="video-container">
          <div class="video-placeholder">
            <span>📷</span>
            <p>Enable camera or screen share</p>
          </div>
        </div>

        <!-- Video controls -->
        <div class="video-controls">
          <button id="btn-camera" class="btn btn--icon" title="Toggle webcam">
            📷 Camera
          </button>
          <button id="btn-screen" class="btn btn--icon" title="Share screen">
            🖥️ Screen
          </button>
        </div>
      </section>

      <!-- Transcript pane -->
      <section class="transcript-pane">
        <div class="transcript-header">
          <span>Transcript</span>
          <button id="btn-clear" class="btn btn--ghost btn--sm">Clear</button>
        </div>
        <div id="transcript" class="transcript"></div>
      </section>

    </main>

    <!-- Bottom control bar -->
    <footer>
      <button id="btn-connect" class="btn btn--primary btn--lg">
        ▶ Connect
      </button>
      <button id="btn-mic" class="btn btn--icon btn--lg" disabled>
        🎤 Mic On
      </button>
      <button id="btn-disconnect" class="btn btn--danger btn--lg" disabled>
        ■ Disconnect
      </button>
    </footer>

  </div>

  <script type="module" src="app.js"></script>
</body>
</html>
```

**Step 2: Create `frontend/style.css`**

```css
/* ── Reset & base ─────────────────────────────────────────────────── */
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

:root {
  --bg: #0f0f13;
  --surface: #1a1a23;
  --border: #2e2e3e;
  --accent: #8b5cf6;
  --accent-dim: #6d44cc;
  --danger: #ef4444;
  --text: #e4e4f0;
  --text-muted: #7878a0;
  --user-bubble: #1e3a5f;
  --model-bubble: #1a2a1a;
  --radius: 12px;
  --font: system-ui, -apple-system, sans-serif;
}

html, body { height: 100%; background: var(--bg); color: var(--text); font-family: var(--font); }

/* ── App shell ────────────────────────────────────────────────────── */
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  max-width: 1100px;
  margin: 0 auto;
  padding: 0 16px;
}

/* ── Header ───────────────────────────────────────────────────────── */
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 0;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.logo {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 1.2rem;
  font-weight: 600;
  letter-spacing: -0.3px;
}

.gem { color: var(--accent); font-size: 1.4rem; }

.badge {
  font-size: 0.75rem;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 99px;
  letter-spacing: 0.4px;
  text-transform: uppercase;
}
.badge--idle    { background: var(--surface); color: var(--text-muted); border: 1px solid var(--border); }
.badge--loading { background: #2a2800; color: #f0d000; border: 1px solid #4a4400; }
.badge--live    { background: #0a2e0a; color: #4ade80; border: 1px solid #1a6e1a; animation: pulse 2s infinite; }
.badge--error   { background: #2e0a0a; color: #f87171; border: 1px solid #6e1a1a; }

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50%       { opacity: 0.6; }
}

/* ── Main layout ──────────────────────────────────────────────────── */
main {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  flex: 1;
  overflow: hidden;
  padding: 16px 0;
}

@media (max-width: 700px) {
  main { grid-template-columns: 1fr; }
}

/* ── Video pane ───────────────────────────────────────────────────── */
.video-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.video-container {
  flex: 1;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  position: relative;
  min-height: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.video-container video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.video-placeholder {
  text-align: center;
  color: var(--text-muted);
}
.video-placeholder span { font-size: 2.5rem; }
.video-placeholder p { margin-top: 8px; font-size: 0.9rem; }

.video-controls {
  display: flex;
  gap: 8px;
}

/* ── Transcript pane ──────────────────────────────────────────────── */
.transcript-pane {
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
}

.transcript-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  flex-shrink: 0;
}

.transcript {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  scroll-behavior: smooth;
}

.transcript-entry {
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 0.9rem;
  line-height: 1.5;
  max-width: 90%;
  word-break: break-word;
}
.transcript-entry--user {
  background: var(--user-bubble);
  align-self: flex-end;
  border-bottom-right-radius: 2px;
}
.transcript-entry--model {
  background: var(--model-bubble);
  align-self: flex-start;
  border-bottom-left-radius: 2px;
}
.transcript-entry .label {
  font-size: 0.7rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 3px;
  opacity: 0.7;
}

/* ── Footer ───────────────────────────────────────────────────────── */
footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 16px 0;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}

/* ── Buttons ──────────────────────────────────────────────────────── */
.btn {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  border-radius: 8px;
  cursor: pointer;
  font-family: var(--font);
  font-weight: 500;
  transition: opacity 0.15s, background 0.15s;
  white-space: nowrap;
}
.btn:disabled { opacity: 0.35; cursor: not-allowed; }
.btn:not(:disabled):hover { opacity: 0.85; }

.btn--sm  { padding: 4px 10px; font-size: 0.8rem; }
.btn--lg  { padding: 10px 22px; font-size: 0.95rem; }
.btn--icon { padding: 8px 14px; flex: 1; }

.btn--primary { background: var(--accent); border-color: var(--accent-dim); color: #fff; }
.btn--danger  { background: var(--danger); border-color: #b91c1c; color: #fff; }
.btn--ghost   { background: transparent; border-color: transparent; color: var(--text-muted); }

.btn--active { background: #1a3a1a; border-color: #4ade80; color: #4ade80; }
```

**Step 3: Commit**

```bash
git add frontend/index.html frontend/style.css
git commit -m "feat: add frontend HTML and dark-themed CSS"
```

---

## Task 7: Main App Orchestration

**Files:**
- Create: `frontend/app.js`

Wires together the UI, `GeminiLiveClient`, `AudioStreamer`, `VideoStreamer`, `ScreenCapture`, and `AudioPlayer`.

**Step 1: Create `frontend/app.js`**

```javascript
/**
 * app.js
 * Entry point. Wires UI events to GeminiLiveClient + media utilities.
 */

import { GeminiLiveClient } from "./gemini-live.js";
import { AudioStreamer, VideoStreamer, ScreenCapture, AudioPlayer } from "./media-utils.js";

// ─── State ────────────────────────────────────────────────────────────────────
let gemini = null;
let audioStreamer = null;
let videoStreamer = null;
let screenCapture = null;
const audioPlayer = new AudioPlayer();

let micActive = false;
let cameraActive = false;
let screenActive = false;

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const btnConnect    = document.getElementById("btn-connect");
const btnDisconnect = document.getElementById("btn-disconnect");
const btnMic        = document.getElementById("btn-mic");
const btnCamera     = document.getElementById("btn-camera");
const btnScreen     = document.getElementById("btn-screen");
const btnClear      = document.getElementById("btn-clear");
const transcript    = document.getElementById("transcript");
const videoContainer= document.getElementById("video-container");
const statusBadge   = document.getElementById("status-badge");

// ─── Helpers ──────────────────────────────────────────────────────────────────

function setStatus(text, type = "idle") {
  statusBadge.textContent = text;
  statusBadge.className = `badge badge--${type}`;
}

function addTranscript(role, text) {
  if (!text.trim()) return;
  const entry = document.createElement("div");
  entry.className = `transcript-entry transcript-entry--${role}`;
  const label = document.createElement("div");
  label.className = "label";
  label.textContent = role === "user" ? "You" : "Gemini";
  entry.appendChild(label);
  entry.appendChild(document.createTextNode(text));
  transcript.appendChild(entry);
  transcript.scrollTop = transcript.scrollHeight;
}

function showVideoElement(videoEl) {
  // Remove placeholder or previous video
  videoContainer.innerHTML = "";
  videoEl.style.width = "100%";
  videoEl.style.height = "100%";
  videoEl.style.objectFit = "cover";
  videoContainer.appendChild(videoEl);
}

function showVideoPlaceholder() {
  videoContainer.innerHTML = `
    <div class="video-placeholder">
      <span>📷</span>
      <p>Enable camera or screen share</p>
    </div>`;
}

function updateMicButton() {
  btnMic.textContent = micActive ? "🔇 Mic Off" : "🎤 Mic On";
  btnMic.classList.toggle("btn--active", micActive);
}

function updateCameraButton() {
  btnCamera.classList.toggle("btn--active", cameraActive);
}

function updateScreenButton() {
  btnScreen.classList.toggle("btn--active", screenActive);
}

// ─── Connect / Disconnect ─────────────────────────────────────────────────────

async function connect() {
  btnConnect.disabled = true;
  setStatus("Connecting…", "loading");

  gemini = new GeminiLiveClient({
    onAudio: (base64) => audioPlayer.play(base64),
    onTranscript: (role, text) => addTranscript(role, text),
    onStatus: (msg) => {
      const isLive = msg.toLowerCase().includes("start talking");
      setStatus(msg, isLive ? "live" : "loading");
      if (isLive) {
        btnMic.disabled = false;
        btnDisconnect.disabled = false;
        // Auto-start mic
        startMic();
      }
    },
    onError: (err) => {
      setStatus(err, "error");
      btnConnect.disabled = false;
      btnMic.disabled = true;
      btnDisconnect.disabled = true;
    },
  });

  await gemini.connect();
}

function disconnect() {
  stopMic();
  stopCamera();
  stopScreen();
  gemini?.disconnect();
  gemini = null;
  audioPlayer.interrupt();
  setStatus("Idle", "idle");
  btnConnect.disabled = false;
  btnMic.disabled = true;
  btnDisconnect.disabled = true;
}

// ─── Mic ──────────────────────────────────────────────────────────────────────

async function startMic() {
  if (micActive) return;
  try {
    audioStreamer = new AudioStreamer((base64) => gemini?.sendAudio(base64));
    await audioStreamer.start();
    micActive = true;
    updateMicButton();
  } catch (err) {
    console.error("Mic error:", err);
    addTranscript("model", `⚠️ Mic error: ${err.message}`);
  }
}

function stopMic() {
  audioStreamer?.stop();
  audioStreamer = null;
  micActive = false;
  updateMicButton();
}

function toggleMic() {
  if (micActive) stopMic();
  else startMic();
}

// ─── Camera ───────────────────────────────────────────────────────────────────

async function startCamera() {
  if (cameraActive) return;
  // Stop screen share if active
  if (screenActive) stopScreen();
  try {
    videoStreamer = new VideoStreamer((base64) => gemini?.sendImage(base64));
    const videoEl = await videoStreamer.start({ fps: 1, width: 640, height: 480 });
    showVideoElement(videoEl);
    cameraActive = true;
    updateCameraButton();
  } catch (err) {
    console.error("Camera error:", err);
    addTranscript("model", `⚠️ Camera error: ${err.message}`);
  }
}

function stopCamera() {
  videoStreamer?.stop();
  videoStreamer = null;
  cameraActive = false;
  updateCameraButton();
  if (!screenActive) showVideoPlaceholder();
}

function toggleCamera() {
  if (cameraActive) stopCamera();
  else startCamera();
}

// ─── Screen Share ─────────────────────────────────────────────────────────────

async function startScreen() {
  if (screenActive) return;
  if (cameraActive) stopCamera();
  try {
    screenCapture = new ScreenCapture((base64) => gemini?.sendImage(base64));
    const videoEl = await screenCapture.start({ fps: 1 });
    showVideoElement(videoEl);
    screenActive = true;
    updateScreenButton();
    // Auto-stop when user cancels browser share dialog
    videoEl.srcObject?.getVideoTracks()[0]?.addEventListener("ended", stopScreen);
  } catch (err) {
    console.error("Screen share error:", err);
    addTranscript("model", `⚠️ Screen share error: ${err.message}`);
  }
}

function stopScreen() {
  screenCapture?.stop();
  screenCapture = null;
  screenActive = false;
  updateScreenButton();
  if (!cameraActive) showVideoPlaceholder();
}

function toggleScreen() {
  if (screenActive) stopScreen();
  else startScreen();
}

// ─── Button listeners ─────────────────────────────────────────────────────────

btnConnect.addEventListener("click", connect);
btnDisconnect.addEventListener("click", disconnect);
btnMic.addEventListener("click", toggleMic);
btnCamera.addEventListener("click", toggleCamera);
btnScreen.addEventListener("click", toggleScreen);
btnClear.addEventListener("click", () => (transcript.innerHTML = ""));
```

**Step 2: Commit**

```bash
git add frontend/app.js
git commit -m "feat: add main app orchestration wiring UI to Gemini client and media utils"
```

---

## Task 8: End-to-End Verification

**Step 1: Start the server**

```bash
cd C:/Users/simon/Downloads/gemini3.1_flash_live_nate_herk
source .venv/Scripts/activate
python server.py
```

Expected output:
```
✓  Server running → http://localhost:8000
```

**Step 2: Open the app in Chrome**

Navigate to `http://localhost:8000`

**Step 3: Verify token endpoint**

In browser DevTools → Network, click **Connect**. You should see:
- `POST /api/token` → 200 with `{ token: "...", expires_at: "..." }`
- WebSocket connection to `wss://generativelanguage.googleapis.com/...` opens

**Step 4: Verify voice conversation**

- Status badge changes to `Connected — start talking!` (green pulsing)
- Mic activates automatically
- Say "Hello, can you hear me?"
- Expected: Gemini responds with voice + transcript appears in the panel

**Step 5: Verify webcam vision**

- Click **Camera**
- Your webcam feed appears in the left panel
- Ask "What can you see?"
- Expected: Gemini describes what it sees from your webcam

**Step 6: Verify screen share**

- Click **Screen**, select a browser window or screen
- Ask "What's on my screen?"
- Expected: Gemini describes the screen content

**Step 7: Verify barge-in**

- While Gemini is speaking, say something
- Expected: Gemini stops immediately and responds to the interruption

**Step 8: Final commit**

```bash
git add .
git commit -m "feat: complete Gemini Live audio+video showcase app"
```

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `GEMINI_API_KEY is not set` | Missing `.env` | Add key to `.env` |
| 500 on `/api/token` | Key invalid or no v1alpha access | Check key in Google AI Studio |
| WebSocket closes immediately | Ephemeral token expired | Token valid 30 min; reconnect |
| No audio output | AudioContext blocked by browser | Click anywhere on page first (autoplay policy) |
| Mic not working | Browser permission denied | Allow mic in browser prompt |
| Blank video pane | Camera permission denied | Allow camera in browser prompt |
