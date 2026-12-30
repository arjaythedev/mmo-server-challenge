const ATTACK_SECONDS = 0.006
const RELEASE_SECONDS = 0.02
const SILENCE = 0.0008
const NOISE_BOOST = 1.6

const noiseBuffers = new WeakMap()

function noiseBuffer(audio) {
  if (!noiseBuffers.has(audio)) {
    const buffer = audio.createBuffer(1, audio.sampleRate, audio.sampleRate)
    const samples = buffer.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1
    noiseBuffers.set(audio, buffer)
  }
  return noiseBuffers.get(audio)
}

export class Voice {
  constructor(audio, output, loudness, pitch = 1) {
    this.audio = audio
    this.output = output
    this.loudness = loudness
    this.pitch = pitch
  }

  tone(wave, from, to, length, level, delay = 0) {
    const oscillator = this.audio.createOscillator()
    oscillator.type = wave
    const start = this.playFading(oscillator, oscillator, length, level, delay)
    this.slide(oscillator.frequency, from, to, start, length)
  }

  noise(from, to, length, level, delay = 0) {
    const source = this.audio.createBufferSource()
    const filter = this.audio.createBiquadFilter()
    source.buffer = noiseBuffer(this.audio)
    source.loop = true
    filter.type = 'bandpass'
    filter.Q.value = 0.8
    source.connect(filter)
    const start = this.playFading(source, filter, length, level * NOISE_BOOST, delay)
    this.slide(filter.frequency, from, to, start, length)
  }

  playFading(source, lastNode, length, level, delay) {
    const fader = this.audio.createGain()
    const start = this.audio.currentTime + delay
    fader.gain.setValueAtTime(0, start)
    fader.gain.linearRampToValueAtTime(level * this.loudness, start + ATTACK_SECONDS)
    fader.gain.exponentialRampToValueAtTime(SILENCE, start + length)
    lastNode.connect(fader)
    fader.connect(this.output)
    source.start(start)
    source.stop(start + length + RELEASE_SECONDS)
    return start
  }

  slide(frequency, from, to, start, length) {
    frequency.setValueAtTime(from, start)
    frequency.exponentialRampToValueAtTime(to, start + length)
  }
}
