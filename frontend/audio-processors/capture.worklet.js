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
