# Debugging the Gemini 3.1 Flash Live Demo

This document covers the issues found and fixed when bringing up the
[Gemini Live API](https://ai.google.dev/gemini-api/docs/live-api) demo
using the **`gemini-3.1-flash-live-preview`** model with real-time audio
and camera input.

---

## Context

The demo showcases two things:

- **Gemini Live API** — a stateful WebSocket-based API that supports
  bidirectional, real-time audio and video streaming.
- **`gemini-3.1-flash-live-preview`** — Google's latest multimodal live
  model, capable of seeing through your camera and responding conversationally
  in real time.

The server (`server.py`) serves the frontend and vends an API key to the
browser. The browser opens a WebSocket directly to
`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent`
and streams audio and video frames to the model.

---

## Problem 1 — Ephemeral Token Approach Was Broken

### What happened

The original implementation tried to create an ephemeral token via
`genai_client.auth_tokens.create()` and pass the resulting resource name
(`auth_tokens/<hash>`) to the browser as the `?key=` query parameter on
the WebSocket URL. Gemini rejected this immediately with:

```
WebSocket closed 1007 — API key not valid. Please pass a valid API key.
```

The Gemini Live API's `?key=` parameter only accepts a raw API key string,
not an `AuthToken` resource name.

Switching to `?token=auth_tokens/<hash>` kept the connection open but
`setupComplete` was never received — the session never started.

### Fix

For a local demo running on `localhost`, the simplest correct approach is
to return the real API key from the server's `/api/token` endpoint:

```python
async def get_ephemeral_token(request):
    return web.json_response({"token": GEMINI_API_KEY})
```

The browser then connects with `?key=<GEMINI_API_KEY>` which the Gemini
Live API accepts.

### What the initial implementation should have done

The ephemeral token approach is correct for production (it avoids exposing
the API key to the browser), but the SDK's `auth_tokens.create()` is
marked `ExperimentalWarning` and the token format it returns is not yet
directly usable in a browser WebSocket URL. Until Google stabilises this
flow, a local demo should simply proxy the key from the server or use a
short-lived backend WebSocket proxy instead.

---

## Problem 2 — `realtimeInput.mediaChunks` Is Deprecated

### What happened

After fixing the API key, the WebSocket connected and `setupComplete` was
received. But as soon as the microphone started sending audio frames, the
connection closed:

```
WebSocket closed 1007 — realtime_input.media_chunks is deprecated.
Use audio, video, or text instead.
```

The original code was sending:

```json
{ "realtimeInput": { "mediaChunks": [{ "mimeType": "audio/pcm;rate=16000", "data": "..." }] } }
```

### Fix

Update to the current Gemini Live API message format:

```json
{ "realtimeInput": { "audio": { "mimeType": "audio/pcm;rate=16000", "data": "..." } } }
{ "realtimeInput": { "video": { "mimeType": "image/jpeg", "data": "..." } } }
```

### What the initial implementation should have done

Pin against the API reference at
[ai.google.dev/api/live](https://ai.google.dev/api/live) rather than the
Python SDK examples, which sometimes lag behind the wire format.
`mediaChunks` was deprecated in the same API version (`v1alpha`) that the
app was using — the deprecation message from the server is clear and
should be part of pre-launch testing.

---

## Problem 3 — Wrong API Version in WebSocket URL

### What happened

While investigating, the official docs at
[ai.google.dev/gemini-api/docs/live-api/get-started-websocket](https://ai.google.dev/gemini-api/docs/live-api/get-started-websocket)
showed a `v1beta` endpoint and a `config` top-level key in the setup
message. Switching to `v1beta` produced:

```
WebSocket closed 1007 — Unknown name "config": Cannot find field.
```

The `v1beta` endpoint uses a different protobuf schema than `v1alpha`.
The docs were showing a Python SDK abstraction layer, not the raw wire
format.

### Fix

Stay on `v1alpha` with the `setup` key and `generationConfig` nesting,
which is what `gemini-3.1-flash-live-preview` actually accepts:

```json
{
  "setup": {
    "model": "models/gemini-3.1-flash-live-preview",
    "generationConfig": {
      "responseModalities": ["AUDIO"],
      "speechConfig": { "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": "Aoede" } } }
    },
    "systemInstruction": { "parts": [{ "text": "..." }] },
    "inputAudioTranscription": {},
    "outputAudioTranscription": {}
  }
}
```

### What the initial implementation should have done

Test the raw WebSocket wire format in the browser console before building
the abstraction layer. A two-minute test with `new WebSocket(url)` and
`ws.send(JSON.stringify(...))` confirms the exact field names the model
accepts — no SDK assumptions needed.

---

## Problem 4 — Incoming Messages Were Binary Blobs, Not JSON Strings

### What happened

The `v1alpha` endpoint sends server messages as **binary WebSocket frames**
(arriving as `Blob` objects in the browser), not text frames. The original
`onmessage` handler did:

```js
this._ws.onmessage = (event) => {
  this._handleMessage(event.data);   // event.data is a Blob
};
```

`_handleMessage` immediately called `JSON.parse(raw)` on the `Blob`
object, which throws and returns early. `setupComplete` was never
processed, leaving the app permanently stuck on "Connecting to Gemini…".

### Fix

```js
this._ws.onmessage = async (event) => {
  const data = event.data instanceof Blob ? await event.data.text() : event.data;
  this._handleMessage(data);
};
```

### What the initial implementation should have done

Log `typeof event.data` and `event.data instanceof Blob` in the first
version. The Gemini Live API documentation notes that responses are
returned as binary-framed JSON — a simple `console.log` of the raw
`event.data` in the browser would have revealed this immediately.

---

## Problem 5 — 1006 Disconnections From Session Slot Exhaustion

### What happened

During debugging, many test WebSocket connections were opened in the
browser console without being explicitly closed. Each connection to the
Gemini Live API holds a live session slot tied to the API key. Once
enough slots were consumed, new connections were dropped at the server
side without a WebSocket close frame — appearing in the browser as:

```
WebSocket closed 1006 — (no reason)
```

Code 1006 means the TCP connection was dropped without a proper WebSocket
close handshake — the server just disappeared. This is different from
1007 (bad payload) and was mistaken for an application bug.

### Fix

Hard-refreshing the browser closed all open connections and freed the
session slots. The very next `Connect` attempt succeeded immediately.

### What the initial implementation should have done

- Always call `ws.close()` after test connections.
- Add a close reason to `onclose` for easier diagnosis:
  `console.log('closed', event.code, event.reason, event.wasClean)`.
- Distinguish 1006 (network/slot drop) from 1007 (payload error) in
  the error handling UI rather than showing a generic "Disconnected".

---

## Problem 6 — Fragmented Transcript Display

### What happened

The Gemini Live API streams `outputTranscription` messages one or two
words at a time as the model speaks. Each partial transcript called
`addTranscript("model", text)`, which created a new `<div>` entry per
word. The result:

```
Gemini  I see
Gemini  a person,
Gemini  a laptop,
Gemini  and some
Gemini  office equipment...
```

### Fix

Accumulate streaming words into the last entry when the role matches,
and start a fresh entry only when the turn changes:

```js
function addTranscript(role, text) {
  if (!text.trim()) return;
  const last = transcript.lastElementChild;
  if (last && last.dataset.role === role) {
    last.lastChild.textContent += text;   // append to existing entry
  } else {
    // create new labelled entry
    ...
    entry.dataset.role = role;
    transcript.appendChild(entry);
  }
  transcript.scrollTop = transcript.scrollHeight;
}
```

The `turnComplete` signal from `serverContent` marks the end of each
model turn, resetting the accumulation role so the next response starts
a clean entry.

### What the initial implementation should have done

The Gemini Live API documentation explicitly notes that transcriptions
arrive as incremental chunks. The transcript renderer should have been
designed for streaming from the start — either by appending to a running
entry or by buffering until `turnComplete`.

---

## Problem 7 — Microphone Audio Level Too Low

### What happened

Even when connected, Gemini occasionally failed to detect speech. A
direct audio level test showed a peak RMS of **0.024** from raw
`getUserMedia`, but the AudioWorklet — which captures with
`echoCancellation: true` and `noiseSuppression: true` — delivered only
**0.002 RMS**, a 12× reduction. Echo cancellation on a laptop microphone
array aggressively suppresses any audio it considers "echo", including
the user's own voice when speakers are active.

### Fix

```js
audio: {
  sampleRate: 16000,
  channelCount: 1,
  echoCancellation: false,   // was true
  noiseSuppression: false,   // was true
  autoGainControl: true,
}
```

The Gemini Live API handles its own voice-activity detection and is
designed to receive raw PCM. Letting the browser pre-process the signal
hurts more than it helps.

### What the initial implementation should have done

Measure the RMS level at the worklet output before wiring it up to the
API. A simple check — `Math.sqrt(samples.reduce((s,v)=>s+v*v,0)/samples.length)` —
immediately reveals whether audio is reaching the API at a useful level.
For a speech-to-speech use case like the Gemini Live API, echo
cancellation and noise suppression should be off by default.

---

## Summary Table

| # | Problem | Root cause | Fix |
|---|---------|-----------|-----|
| 1 | 1007 "API key not valid" | Ephemeral token resource name used as `?key=` | Return real API key from server for local demo |
| 2 | 1007 after setupComplete | `realtimeInput.mediaChunks` deprecated | Use `realtimeInput.audio` / `.video` |
| 3 | 1007 "Unknown name config" | v1beta schema used on wrong endpoint | Stay on v1alpha with `setup` + `generationConfig` |
| 4 | Stuck on "Connecting…" forever | Binary blob not decoded before `JSON.parse` | `await event.data.text()` when `instanceof Blob` |
| 5 | 1006 random drops | Debug connections exhausting session slots | Hard-refresh; always close test WebSockets |
| 6 | Fragmented transcript | New `<div>` per streaming word | Accumulate into last entry; reset on `turnComplete` |
| 7 | Gemini can't hear voice | Echo cancellation silencing input | Disable `echoCancellation` and `noiseSuppression` |

---

## Key Takeaways for Gemini Live API Integrations

1. **Test the wire format first.** Open a raw WebSocket in the browser
   console before writing any abstraction. Confirm `setupComplete` arrives
   and audio survives at least 5 seconds before building the UI layer.

2. **Log `event.wasClean`, `event.code`, and `event.reason`** on every
   close. 1006 (no close frame) and 1007 (bad payload) need different
   responses — the former is usually external, the latter is your code.

3. **`v1alpha` is the correct version** for `gemini-3.1-flash-live-preview`
   at the time of writing. The top-level key is `setup`, with
   `generationConfig` nested inside. Do not use `config` (v1beta).

4. **Send raw PCM.** Disable browser echo cancellation and noise
   suppression — the Gemini Live API does its own VAD and is built for
   clean 16 kHz PCM16 LE input.

5. **Design the transcript for streaming.** `outputTranscription` arrives
   word by word. Always accumulate into the current turn entry and flush
   on `turnComplete`.
