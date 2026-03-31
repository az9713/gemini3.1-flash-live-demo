/**
 * gemini-live.js
 * WebSocket client for Gemini Live API via a local backend WebSocket gateway.
 *
 * Usage:
 *   const client = new GeminiLiveClient({ onAudio, onTranscript, onStatus, onError });
 *   await client.connect();
 *   client.sendAudio(base64);
 *   client.sendImage(base64);
 *   client.disconnect();
 */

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
  constructor({ onAudio, onTranscript, onTurnComplete, onStatus, onError }) {
    this._onAudio = onAudio;
    this._onTranscript = onTranscript;
    this._onTurnComplete = onTurnComplete || (() => {});
    this._onStatus = onStatus;
    this._onError = onError;
    this._ws = null;
    this.connected = false;
  }

  /** Fetch one-time backend ticket, then open local WebSocket proxy. */
  async connect() {
    this._onStatus("Fetching session ticket…");
    let ticket;
    try {
      const res = await fetch("/api/ws-ticket", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      ticket = data.ticket;
    } catch (err) {
      this._onError(`Session ticket error: ${err.message}`);
      return;
    }

    this._onStatus("Connecting to backend gateway…");
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${protocol}//${window.location.host}/ws/live?ticket=${encodeURIComponent(ticket)}`;
    this._ws = new WebSocket(url);

    this._ws.onopen = () => {
      this._sendSetup();
    };

    this._ws.onmessage = async (event) => {
      const data = event.data instanceof Blob ? await event.data.text() : event.data;
      this._handleMessage(data);
    };

    this._ws.onerror = () => {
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
        audio: { data: base64, mimeType: "audio/pcm;rate=16000" },
      },
    });
  }

  sendImage(base64) {
    if (!this.connected) return;
    this._send({
      realtimeInput: {
        video: { data: base64, mimeType: "image/jpeg" },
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

    // Turn complete — next response should start a new entry
    if (sc.turnComplete) {
      this._onTurnComplete();
    }
  }
}
