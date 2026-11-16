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

const { learn, tasteVerdict, TASTE } = require('../curate')
const towel = { id: '1', source: 'pinterest', tags: ['pinterest', 'Hair Towel Aesthetic', 'Bathroom Decor'] }
const never = () => 0.999 // a random() that never lands inside a skip chance
const always = () => 0

test('each hide lowers the pin tags, skipping more, until they mute', () => {
  let taste = {}
  assert.equal(tasteVerdict(taste, towel, always), 'show')
  taste = learn(taste, towel, -1)
  assert.deepEqual(taste, { 'hair towel aesthetic': -1, 'bathroom decor': -1 })
  // Two tags one down each: a 0.6 chance to skip.
  assert.equal(tasteVerdict(taste, towel, () => 0.59), 'skip')
  assert.equal(tasteVerdict(taste, towel, () => 0.61), 'show')
  for (let i = 1; i < TASTE.hidesToMute; i++) taste = learn(taste, towel, -1)
  assert.equal(tasteVerdict(taste, towel, never), 'mute')
})

test('one shared tag pulls a different pin down too', () => {
  const taste = learn(learn({}, towel, -1), towel, -1)
  const other = { id: '2', source: 'x', tags: ['Bathroom Decor', 'Tiles'] }
  assert.equal(tasteVerdict(taste, other, () => 0.59), 'skip')
  assert.equal(tasteVerdict(taste, other, () => 0.61), 'show')
})

test('the source tag never learns, so hiding never silences a whole source', () => {
  let taste = {}
  for (let i = 0; i < 10; i++) taste = learn(taste, { id: 'x', source: 'r/Art', tags: ['r/Art'] }, -1)
  assert.deepEqual(taste, {})
  assert.equal(tasteVerdict(taste, { id: 'y', source: 'r/Art', tags: ['r/Art', 'u/someone'] }, never), 'show')
})

test('saving gives a tag back, up to a ceiling', () => {
  let taste = learn({}, towel, -1)
  taste = learn(taste, towel, 1)
  assert.deepEqual(taste, {})
  for (let i = 0; i < 5; i++) taste = learn(taste, towel, 1)
  assert.equal(taste['bathroom decor'], TASTE.maxCredit)
})

test('muted words also mute matching tags', () => {
  const keep = pinFilter({ mutedWords: ['bathroom decor'] }, new Set(), never)
  assert.equal(keep(towel), false)
  assert.equal(keep({ id: '3', title: 'Kitchen', tags: [] }), true)
})

const { commonTags, withoutCommon } = require('../curate')

test('a tag on more than a fifth of what is loaded is common, and hiding ignores it', () => {
  const pins = [...Array(30)].map((_, i) => ({ id: String(i), source: 's', tags: ['s', '#Art', i < 3 ? '#zelda' : `#x${i}`] }))
  const common = commonTags(pins)
  assert.deepEqual([...common].sort(), ['#art', 's'])
  assert.deepEqual(withoutCommon(pins[0], common).tags, ['#zelda'])
  let taste = {}
  for (let i = 0; i < 3; i++) taste = learn(taste, withoutCommon(pins[0], common), -1)
  assert.deepEqual(taste, { '#zelda': -3 })
  // Another art post without #zelda still shows.
  assert.equal(tasteVerdict(taste, pins[10], never, common), 'show')
  assert.equal(tasteVerdict(taste, pins[1], never, common), 'mute')
})

test('too little loaded to call anything common', () => {
  assert.equal(commonTags([{ id: '1', tags: ['a'] }]).size, 0)
})
