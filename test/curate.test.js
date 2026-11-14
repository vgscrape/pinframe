const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mutedMatcher, pinFilter, shapeFits } = require('../curate')

test('muted words match whole words and their plurals, not parts of other words', () => {
  const muted = mutedMatcher(['cat', 'Wedding cake', 'dress'])
  assert.equal(muted('Cats on a sofa'), true)
  assert.equal(muted('A black cat.'), true)
  assert.equal(muted('Three-tier wedding cakes'), true)
  assert.equal(muted('Summer dresses'), true)
  assert.equal(muted('Category ideas'), false)
  assert.equal(muted('concatenate'), false)
  assert.equal(muted('Wedding flowers'), false)
  assert.equal(muted(''), false)
})

test('muted words handle accents and regex characters as plain text', () => {
  assert.equal(mutedMatcher(['café'])('Paris café corner'), true)
  assert.equal(mutedMatcher(['c++'])('Learning c++ fast'), true)
  assert.equal(mutedMatcher(['a.b'])('aXb'), false)
})

test('no muted words mutes nothing', () => {
  assert.equal(mutedMatcher([])('anything'), false)
  assert.equal(mutedMatcher(['  ', ''])('anything'), false)
})

test('the pin filter drops hidden pins, saved pins when asked, and muted titles', () => {
  const pins = [
    { id: 'a', title: 'Kitchen ideas' },
    { id: 'b', title: 'Garden shed' },
    { id: 'c', title: 'Kitchen island' },
    { id: 'd', title: '' },
  ]
  const kept = (rules, saved) => pins.filter(pinFilter(rules, new Set(saved))).map(p => p.id)
  assert.deepEqual(kept({}), ['a', 'b', 'c', 'd'])
  assert.deepEqual(kept({ hidden: ['b'] }), ['a', 'c', 'd'])
  assert.deepEqual(kept({ skipSaved: false }, ['a']), ['a', 'b', 'c', 'd'])
  assert.deepEqual(kept({ skipSaved: true }, ['a']), ['b', 'c', 'd'])
  assert.deepEqual(kept({ mutedWords: ['kitchen'] }), ['b', 'd'])
})

test('shape filters let squares through either way', () => {
  assert.equal(shapeFits('any', 0.5), true)
  assert.equal(shapeFits('portrait', 1.5), true)
  assert.equal(shapeFits('portrait', 1), true)
  assert.equal(shapeFits('portrait', 0.6), false)
  assert.equal(shapeFits('landscape', 0.6), true)
  assert.equal(shapeFits('landscape', 1), true)
  assert.equal(shapeFits('landscape', 1.5), false)
})
