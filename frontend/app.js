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
  // Append to the last entry if same role, otherwise create a new one
  const last = transcript.lastElementChild;
  if (last && last.dataset.role === role) {
    last.lastChild.textContent += text;
  } else {
    const entry = document.createElement("div");
    entry.className = `transcript-entry transcript-entry--${role}`;
    entry.dataset.role = role;
    const label = document.createElement("div");
    label.className = "label";
    label.textContent = role === "user" ? "You" : "Gemini";
    entry.appendChild(label);
    entry.appendChild(document.createTextNode(text));
    transcript.appendChild(entry);
  }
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
    onTurnComplete: () => {
      // Force the next Gemini message to start a new transcript entry
      const last = transcript.lastElementChild;
      if (last && last.dataset.role === "model") last.dataset.role = "model-done";
    },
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
