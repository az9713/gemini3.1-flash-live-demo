/**
 * media-utils.js
 * Audio and video streaming helpers for the Gemini Live API.
 *
 * Classes (all exported):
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
        echoCancellation: false,
        noiseSuppression: false,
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
