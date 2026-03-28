/**
 * playback.worklet.js
 * Runs in the AudioWorklet thread. Accepts Float32 PCM data via port messages
 * and drains the buffer into the output each quantum.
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
      // event.data is Float32Array converted on main thread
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
