// Curate: which pins the frame is allowed to show. Loaded by the widget page as a plain script and
// by the tests through require, so it stays free of DOM and Electron.

const SHAPES = ['any', 'portrait', 'landscape']
// Height/width past which a pin counts as portrait or landscape. Squares (and near-squares,
// common for product shots) pass either filter rather than vanishing from both.
const SQUARE_BAND = [0.9, 1.1]

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// A muted word matches as a whole word, plus plurals, so "cat" mutes "Cats on sofas" but not
// "concatenate" or "Category ideas". Multi-word phrases work the same way.
function mutedMatcher(words) {
  const clean = words.map(w => w.trim().toLowerCase()).filter(Boolean)
  if (clean.length === 0) return () => false
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${clean.map(escapeRegExp).join('|')})(s|es)?(?=$|[^\\p{L}\\p{N}])`, 'iu')
  return title => re.test(title)
}

// What hiding teaches. Every hide costs each of the pin's tags one point; every save gives one
// back. A pin whose tags are down is skipped some of the time, more the further down they are, and
// a tag that reaches -hidesToMute is never shown again. Source tags (the board, subreddit or
// search the pin came from) are left out: every pin from a source carries it, so three hides would
// silence a whole source you chose.
const TASTE = {
  hidesToMute: 3,
  skipChancePerHide: 0.3, // per point below zero, summed over the pin's tags
  maxSkipChance: 0.9, // short of muted, a pin always keeps some chance
  maxCredit: 2, // saves can lift a tag this far above zero, so one save can't excuse many hides
}

const tagKey = tag => tag.trim().toLowerCase()
// Generic tags ride along on much of a source (#art on an art feed); past this share of what's
// loaded a tag is treated like the source tag. Below MIN_PINS loaded there's too little to tell.
const COMMON_SHARE = 0.2
const COMMON_MIN_PINS = 20

function commonTags(pins) {
  if (pins.length < COMMON_MIN_PINS) return new Set()
  const counts = new Map()
  for (const pin of pins) for (const key of new Set((pin.tags ?? []).map(tagKey))) counts.set(key, (counts.get(key) ?? 0) + 1)
  return new Set([...counts].filter(([, n]) => n / pins.length > COMMON_SHARE).map(([key]) => key))
}

// The pin as hiding and saving should learn from it: without its common tags.
const withoutCommon = (pin, common) => ({ ...pin, tags: (pin.tags ?? []).filter(t => !common.has(tagKey(t))) })

const learnable = (pin, common = new Set()) => (pin.tags ?? []).filter(t => t !== pin.source).map(tagKey).filter(k => k && !common.has(k))

// Returns the new taste object; the one given is left alone.
function learn(taste, pin, delta) {
  const next = { ...taste }
  for (const tag of learnable(pin)) {
    const w = Math.min((next[tag] ?? 0) + delta, TASTE.maxCredit)
    if (w === 0) delete next[tag]
    else next[tag] = w
  }
  return next
}

// 'mute', 'skip' or 'show' for a pin, with random() deciding the skips.
function tasteVerdict(taste, pin, random = Math.random, common = new Set()) {
  let below = 0
  for (const tag of learnable(pin, common)) {
    const w = taste[tag] ?? 0
    if (w <= -TASTE.hidesToMute) return 'mute'
    if (w < 0) below -= w
  }
  const chance = Math.min(below * TASTE.skipChancePerHide, TASTE.maxSkipChance)
  return random() < chance ? 'skip' : 'show'
}

// Checks that need only the pin's data, made before its image is even fetched. Muted words match
// the title and, word for word, the pin's tags.
function pinFilter({ hidden = [], mutedWords = [], skipSaved = false, taste = {} }, savedIds = new Set(), random = Math.random, common = new Set()) {
  const hiddenIds = new Set(hidden)
  const muted = mutedMatcher(mutedWords)
  return pin => !hiddenIds.has(pin.id)
    && !(skipSaved && savedIds.has(pin.id))
    && !muted(pin.title ?? '')
    && !(pin.tags ?? []).some(muted)
    && tasteVerdict(taste, pin, random, common) === 'show'
}

// The shape check, once the image has decoded and its proportions are known.
function shapeFits(shape, ratio) {
  if (shape === 'portrait') return ratio >= SQUARE_BAND[0]
  if (shape === 'landscape') return ratio <= SQUARE_BAND[1]
  return true
}

const curate = { SHAPES, TASTE, mutedMatcher, pinFilter, shapeFits, learn, tasteVerdict, commonTags, withoutCommon }
if (typeof module === 'object') module.exports = curate
else window.curate = curate
