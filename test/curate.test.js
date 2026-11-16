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

const { learn, tasteVerdict, TASTE, commonWords, withoutCommon, memeish, tagWords } = require('../curate')
const never = () => 0.999 // a random() that never lands inside a skip chance

// Tags Pinterest gave caption memes on the home feed, 2026-11-16.
const memeA = { id: 'a', source: 'home feed', title: '', tags: ['Funny Quotes', 'Relatable Quotes', 'Memes', 'Funny Tweets'] }
const memeB = { id: 'b', source: 'home feed', title: '', tags: ['Entertaining Quotes', 'Pov Funny Quotes', 'Ice Spice Tweets'] }
const memeC = { id: 'c', source: 'home feed', title: '', tags: ['Life Quotes', 'Memes', 'Quotes'] }
const memeD = { id: 'd', source: 'home feed', title: '', tags: ['Funny Status Quotes', 'Student Humor', 'Funny Tweets'] }
const sonic = { id: 's', source: 'home feed', title: '', tags: ['Sonic Fan Art', 'Dreamcast Blue', '90s Webcore'] }

test('tags split into words, with plurals folded in and filler words dropped', () => {
  assert.deepEqual(tagWords('Funny Tumblr Posts'), ['funny', 'tumblr', 'post'])
  assert.deepEqual(tagWords('Pin Ideas For The Kitchen'), ['kitchen'])
  assert.deepEqual(tagWords('#Zelda'), ['zelda'])
  assert.deepEqual(tagWords('@halgalaz.bsky.social'), ['@halgalaz.bsky.social'])
  assert.deepEqual(tagWords('Glass Mosaic'), ['glass', 'mosaic'])
})

test('memes, tweets and quote cards are recognised by their tags or title', () => {
  for (const pin of [memeA, memeB, memeC, memeD]) assert.equal(memeish(pin), true, pin.tags.join(', '))
  assert.equal(memeish({ id: 'x', title: 'POV: you open the fridge', tags: [] }), true)
  assert.equal(memeish({ id: 'x', title: '', tags: ['Funny Tumblr Posts'] }), true)
  assert.equal(memeish(sonic), false)
  // "Funny" alone also tags cartoons and profile pictures.
  assert.equal(memeish({ id: 'x', title: '', tags: ['Funny Profile Picture', 'Swag Cartoon'] }), false)
})

test('skip memes leaves them out of the frame, and only when it is on', () => {
  assert.equal(pinFilter({ skipMemes: true }, new Set(), never)(memeA), false)
  assert.equal(pinFilter({ skipMemes: true }, new Set(), never)(sonic), true)
  assert.equal(pinFilter({ skipMemes: false }, new Set(), never)(memeA), true)
})

test('memes with different tags add up word by word, until the kind is muted', () => {
  let taste = {}
  for (const pin of [memeA, memeB, memeC]) taste = learn(taste, pin, -1)
  assert.equal(taste.quote, -3)
  assert.equal(taste.meme, -2)
  // A fourth meme with tags never hidden before is already mostly skipped...
  assert.equal(tasteVerdict(taste, memeD, () => 0.85), 'skip')
  // ...and one more hide puts two of its words at the floor, which mutes it.
  taste = learn(taste, memeD, -1)
  assert.equal(tasteVerdict(taste, memeD, never), 'mute')
  // Nothing learned touches the Sonic art.
  assert.equal(tasteVerdict(taste, sonic, () => 0), 'show')
})

test('one word at the floor only skips; it takes two to mute', () => {
  let taste = {}
  for (let i = 0; i < 5; i++) taste = learn(taste, { id: String(i), source: 's', tags: ['Aesthetic'] }, -1)
  assert.equal(taste.aesthetic, -5)
  assert.equal(tasteVerdict(taste, { id: 'z', source: 's', tags: ['Aesthetic Room'] }, never), 'show')
  assert.equal(tasteVerdict(taste, { id: 'z', source: 's', tags: ['Aesthetic Room'] }, () => 0.5), 'skip')
})

test('the source tag never learns, so hiding never silences a whole source', () => {
  let taste = {}
  for (let i = 0; i < 10; i++) taste = learn(taste, { id: 'x', source: 'r/Art', tags: ['r/Art'] }, -1)
  assert.deepEqual(taste, {})
})

test('a poster learns as one word, so an artist can be learned', () => {
  let taste = {}
  for (const id of ['1', '2', '3']) taste = learn(taste, { id, source: 'r/Art', tags: ['r/Art', 'u/someone', 'Castle'] }, -1)
  assert.equal(taste['u/someone'], -3)
  assert.equal(tasteVerdict(taste, { id: '4', source: 'r/Art', tags: ['r/Art', 'u/someone', 'Castle'] }, never), 'mute')
})

test('saving gives words back, up to a ceiling', () => {
  let taste = learn({}, sonic, -1)
  taste = learn(taste, sonic, 1)
  assert.deepEqual(taste, {})
  for (let i = 0; i < 5; i++) taste = learn(taste, sonic, 1)
  assert.equal(taste.sonic, TASTE.maxCredit)
})

test('muted words also mute matching tags', () => {
  const keep = pinFilter({ mutedWords: ['dreamcast blue'] }, new Set(), never)
  assert.equal(keep(sonic), false)
  assert.equal(keep({ id: '3', title: 'Kitchen', tags: [] }), true)
})

test('a word on more than a fifth of what is loaded is common, and hiding ignores it', () => {
  const pins = [...Array(30)].map((_, i) => ({ id: String(i), source: 's', tags: ['s', '#Art', i < 3 ? '#zelda' : `#x${i}`] }))
  const common = commonWords(pins)
  assert.deepEqual([...common], ['art'])
  assert.deepEqual(withoutCommon(pins[0], common).tags, ['zelda'])
  let taste = {}
  for (const pin of pins.slice(0, 3)) taste = learn(taste, withoutCommon(pin, common), -1)
  assert.deepEqual(taste, { zelda: -3 })
  assert.equal(tasteVerdict(taste, pins[10], () => 0, common), 'show')
})

test('too little loaded to call anything common', () => {
  assert.equal(commonWords([{ id: '1', tags: ['a'] }]).size, 0)
})
