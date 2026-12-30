const BASE_FREQUENCY = 220

export const SCALE_STEPS = [0, 3, 5, 7, 10, 12, 15]
export const frequencyOf = step => BASE_FREQUENCY * 2 ** (step / 12)

function playSteps(voice, wave, steps, { length, level, gap, delay = 0, from = 1, to = 1 }) {
  steps.forEach((step, i) => {
    const frequency = frequencyOf(step)
    voice.tone(wave, frequency * from, frequency * to, length, level, delay + i * gap)
  })
}

export const SOUNDS = {
  eat(voice) {
    voice.tone('triangle', 420 * voice.pitch, 720 * voice.pitch, 0.09, 0.22)
    voice.tone('square', 210 * voice.pitch, 130, 0.04, 0.05)
  },
  strike(voice) {
    voice.noise(1800, 500, 0.09, 0.35)
    voice.tone('triangle', 260, 90, 0.12, 0.35)
  },
  hurt(voice) {
    voice.noise(700, 180, 0.16, 0.5)
    voice.tone('sawtooth', 170, 55, 0.2, 0.3)
  },
  block(voice) {
    voice.tone('square', 1250, 1180, 0.05, 0.09)
    voice.tone('triangle', 1870, 1700, 0.16, 0.16)
  },
  throwBack(voice) {
    voice.tone('square', 700, 1500, 0.09, 0.1)
    voice.tone('triangle', 1400, 2300, 0.22, 0.14, 0.05)
  },
  shot(voice) {
    voice.noise(900, 2600, 0.08, 0.22)
    voice.tone('sine', 700, 240, 0.11, 0.22)
  },
  kill(voice) {
    playSteps(voice, 'triangle', [0, 7, 12], { length: 0.16, level: 0.24, gap: 0.07 })
    voice.noise(500, 120, 0.2, 0.3)
  },
  fall(voice) {
    voice.tone('sawtooth', 300, 45, 0.7, 0.3)
    voice.noise(600, 90, 0.5, 0.35)
  },
  hatch(voice) {
    voice.noise(3000, 1200, 0.05, 0.3)
    voice.noise(2400, 900, 0.05, 0.3, 0.09)
    playSteps(voice, 'triangle', [0, 5, 12], { length: 0.22, level: 0.2, gap: 0.09, delay: 0.16 })
  },
  dna(voice) {
    playSteps(voice, 'sine', [12, 15, 19], { length: 0.3, level: 0.16, gap: 0.08 })
  },
  rareDna(voice) {
    playSteps(voice, 'triangle', [12, 15, 19, 24, 27, 31], { length: 0.45, level: 0.16, gap: 0.07 })
  },
  splice(voice) {
    voice.tone('sawtooth', 110, 330, 0.22, 0.14)
    voice.tone('triangle', frequencyOf(7), frequencyOf(12), 0.3, 0.22, 0.16)
  },
  grow(voice) {
    voice.tone('triangle', 130, 260, 0.35, 0.28)
    voice.tone('sine', 195, 390, 0.4, 0.18, 0.08)
  },
  leap(voice) {
    playSteps(voice, 'triangle', [0, 3, 7, 12, 15, 19, 24], {
      length: 0.5,
      level: 0.16,
      gap: 0.09,
      from: 0.5,
    })
  },
  layEgg(voice) {
    playSteps(voice, 'sine', [12, 10, 7, 3, 0], { length: 0.5, level: 0.18, gap: 0.15 })
  },
  bloom(voice) {
    playSteps(voice, 'sine', [0, 7, 16], { length: 1.4, level: 0.09, gap: 0.12, from: 2, to: 2 })
  },
  heart(voice) {
    voice.tone('sine', 72, 42, 0.13, 0.75)
    voice.tone('sine', 62, 38, 0.15, 0.55, 0.19)
  },
  light(voice) {
    playSteps(voice, 'sine', [0, 7, 12, 19, 24], { length: 2.2, level: 0.13, gap: 0.22, from: 0.5, to: 0.5 })
  },
}
