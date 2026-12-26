/**
 * Converts mono audio to 16 kHz Int16 PCM in 100 ms chunks.
 */
class PCMProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this._sampleRate = options.processorOptions?.sampleRate || sampleRate;
    this._targetSampleRate = 16000;
    this._buffer = new Int16Array(1600);
    this._length = 0;
    this._closed = false;
    this._phase = 0;
    this._previous = 0;

    this.port.onmessage = ({ data }) => {
      if (data?.type !== "flush" || this._closed) return;
      this._closed = true;
      if (this._length) this._sendChunk();
      this.port.postMessage({ type: "flushed" });
    };
  }

  _sendChunk() {
    const pcm = this._buffer.slice(0, this._length);
    this._length = 0;
    this.port.postMessage(pcm.buffer, [pcm.buffer]);
  }

  process(inputs) {
    if (this._closed) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;

    for (const current of channel) {
      // Keep the output sample position relative to the current input sample,
      // in units of 1 / targetSampleRate, across render quanta.
      while (this._phase <= 0) {
        const weight = 1 + this._phase / this._targetSampleRate;
        const sample = this._previous + (current - this._previous) * weight;
        const clamped = Math.max(-1, Math.min(1, sample));
        this._buffer[this._length++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
        if (this._length === this._buffer.length) this._sendChunk();
        this._phase += this._sampleRate;
      }
      this._phase -= this._targetSampleRate;
      this._previous = current;
    }

    return true;
  }
}

registerProcessor("pcm-processor", PCMProcessor);
