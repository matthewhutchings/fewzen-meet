// Timestamp 20 ms mono blocks in the same clock as the delayed audio output.
class Tap extends AudioWorkletProcessor {
  constructor() {
    super()
    this.data = new Float32Array(Math.round(sampleRate / 50))
    this.used = 0
  }
  process(inputs, outputs) {
    const channel = inputs[0][0]
    const out = outputs[0][0]
    for (let i = 0; i < out.length; i++) {
      out[i] = this.data[this.used++] = channel?.[i] ?? 0
      if (this.used === this.data.length) {
        this.port.postMessage({ pcm: this.data, at: (currentFrame + i + 1 - this.used) / sampleRate })
        this.used = 0
      }
    }
    return true
  }
}
registerProcessor('matthew-tap', Tap)
