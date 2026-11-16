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

// What hiding teaches, word by word. Tags come as phrases that vary from pin to pin ("Funny
// Quotes", "Relatable Quotes", "Memes"), so learning whole tags rarely sees the same one twice;
// their words repeat. Every hide costs each word in the pin's tags one point, every save gives one
// back. A pin is skipped some of the time the further down its words are, and muted outright once
// two of its words are down to -hidesToMute: two, because one word on its own ("aesthetic") is too
// broad to silence everything it touches. The source tag never learns, so hiding never silences a
// source you chose; an @account or u/poster tag learns as one word, so artists can be learned.
const TASTE = {
  hidesToMute: 3,
  wordsToMute: 2,
  skipChancePerPoint: 0.15, // per point below zero, summed over the pin's words
  maxSkipChance: 0.9, // short of muted, a pin always keeps some chance
  maxCredit: 2, // saves can lift a word this far above zero, so one save can't excuse many hides
}

// Too small to say anything about a picture.
const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'you', 'your', 'are', 'from', 'this', 'that', 'pin', 'pins', 'ideas', 'idea', 'image', 'images', 'photo', 'photos', 'picture', 'pictures', 'inspo', 'inspiration'])

// The words a tag teaches: an account tag as itself, any other tag split into words, plurals folded
// in so "memes" and "meme" are one.
function tagWords(tag) {
  const t = tag.trim().toLowerCase()
  if (/^(@|u\/)/.test(t)) return [t]
  return (t.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(w => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    .map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
}

const pinWords = (pin, common = new Set()) =>
  [...new Set((pin.tags ?? []).filter(t => t !== pin.source).flatMap(tagWords))].filter(w => !common.has(w))

// Words on a big share of what's loaded (art, on an art feed) are as generic as the source itself.
// Below COMMON_MIN_PINS loaded there's too little to tell.
const COMMON_SHARE = 0.2
const COMMON_MIN_PINS = 20

function commonWords(pins) {
  if (pins.length < COMMON_MIN_PINS) return new Set()
  const counts = new Map()
  for (const pin of pins) for (const w of pinWords(pin)) counts.set(w, (counts.get(w) ?? 0) + 1)
  return new Set([...counts].filter(([, n]) => n / pins.length > COMMON_SHARE).map(([w]) => w))
}

// The pin as hiding and saving should learn from it: its tags with the common words taken out.
const withoutCommon = (pin, common) => ({
  ...pin,
  tags: (pin.tags ?? []).filter(t => t !== pin.source).map(t => tagWords(t).filter(w => !common.has(w)).join(' ')).filter(Boolean),
})

// Returns the new taste object; the one given is left alone.
function learn(taste, pin, delta) {
  const next = { ...taste }
  for (const word of pinWords(pin)) {
    const w = Math.min((next[word] ?? 0) + delta, TASTE.maxCredit)
    if (w === 0) delete next[word]
    else next[word] = w
  }
  return next
}

// 'mute', 'skip' or 'show' for a pin, with random() deciding the skips.
function tasteVerdict(taste, pin, random = Math.random, common = new Set()) {
  let below = 0
  let floored = 0
  for (const word of pinWords(pin, common)) {
    const w = taste[word] ?? 0
    if (w <= -TASTE.hidesToMute) floored++
    if (w < 0) below -= w
  }
  if (floored >= TASTE.wordsToMute) return 'mute'
  const chance = Math.min(below * TASTE.skipChancePerPoint, TASTE.maxSkipChance)
  return random() < chance ? 'skip' : 'show'
}

// Memes, tweet screenshots and quote cards: what their tags and titles call them. Bare "funny" is
// left out, since it also tags cartoons and profile pictures that aren't text at all.
const MEME_WORDS = new Set(['meme', 'quote', 'tweet', 'relatable', 'humor', 'humour', 'joke', 'sarcasm', 'comeback', 'pov', 'status', 'caption', 'shitpost', 'textpost'])
const MEME_PHRASES = /\b(tumblr posts?|text posts?|funny posts?|social media posts?|funny statuses|reaction pics?)\b/i

const memeish = pin => MEME_PHRASES.test([pin.title ?? '', ...(pin.tags ?? [])].join(' | '))
  || [pin.title ?? '', ...(pin.tags ?? [])].flatMap(tagWords).some(w => MEME_WORDS.has(w))

// Checks that need only the pin's data, made before its image is even fetched. Muted words match
// the title and, word for word, the pin's tags.
function pinFilter({ hidden = [], mutedWords = [], skipSaved = false, skipMemes = false, taste = {} }, savedIds = new Set(), random = Math.random, common = new Set()) {
  const hiddenIds = new Set(hidden)
  const muted = mutedMatcher(mutedWords)
  return pin => !hiddenIds.has(pin.id)
    && !(skipSaved && savedIds.has(pin.id))
    && !(skipMemes && memeish(pin))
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

const curate = { SHAPES, TASTE, mutedMatcher, pinFilter, shapeFits, learn, tasteVerdict, commonWords, withoutCommon, memeish, tagWords }
if (typeof module === 'object') module.exports = curate
else window.curate = curate
