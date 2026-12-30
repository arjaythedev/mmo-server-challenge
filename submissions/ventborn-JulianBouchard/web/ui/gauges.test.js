import assert from 'node:assert'
import test from 'node:test'
import { healthMood, landGauges, soupGauges } from './gauges.js'

const TOP_LEVEL = 9
const mealWith = changes => ({
  eaten: 30,
  from: 20,
  to: 40,
  dna: 7,
  dnaNeeds: 10,
  offer: [],
  leap: 0,
  ...changes,
})

test('the ring shows the way from this size to the next, the strand the way to the next DNA', () => {
  const { ring, strand, size } = landGauges(mealWith({}), 2, TOP_LEVEL)
  assert.equal(ring.part, 0.5)
  assert.equal(ring.text, '10 food to size 4')
  assert.equal(size, 3)
  assert.deepEqual([strand.full, strand.of, strand.isReady], [7, 10, false])
})

test('waiting DNA fills the strand whatever the count says', () => {
  const { strand } = landGauges(mealWith({ dna: 0, offer: [{}] }), 2, TOP_LEVEL)
  assert.deepEqual([strand.full, strand.isReady], [10, true])
})

test('a fully grown creature has a full ring and no next size', () => {
  const { ring } = landGauges(mealWith({ eaten: 400, from: 300, to: 300 }), TOP_LEVEL, TOP_LEVEL)
  assert.equal(ring.part, 1)
  assert.equal(ring.text, 'Fully grown')
})

test('nothing eaten yet, or numbers from the size before, never break the ring', () => {
  assert.equal(landGauges(null, 0, TOP_LEVEL).ring.part, 0)
  assert.equal(landGauges(mealWith({ eaten: 10 }), 2, TOP_LEVEL).ring.part, 0)
  assert.equal(landGauges(mealWith({ eaten: 50 }), 2, TOP_LEVEL).ring.part, 1)
})

test('in the soup the strand counts food and the ring counts growths', () => {
  const { strand, ring } = soupGauges(3, 5, 1, 4)
  assert.deepEqual([strand.full, strand.of, ring.part, ring.steps], [3, 5, 0.25, 4])
  assert.equal(soupGauges(5, 5, 1, 4).strand.isReady, true)
})

test('the health bar warns at half and again at a quarter', () => {
  const moods = [56, 28, 14, 0].map(now => healthMood(now, 56))
  assert.deepEqual(moods, ['well', 'hurt', 'danger', 'danger'])
})
