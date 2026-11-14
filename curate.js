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

// Checks that need only the pin's data, made before its image is even fetched.
function pinFilter({ hidden = [], mutedWords = [], skipSaved = false }, savedIds = new Set()) {
  const hiddenIds = new Set(hidden)
  const muted = mutedMatcher(mutedWords)
  return pin => !hiddenIds.has(pin.id) && !(skipSaved && savedIds.has(pin.id)) && !muted(pin.title ?? '')
}

// The shape check, once the image has decoded and its proportions are known.
function shapeFits(shape, ratio) {
  if (shape === 'portrait') return ratio >= SQUARE_BAND[0]
  if (shape === 'landscape') return ratio <= SQUARE_BAND[1]
  return true
}

const curate = { SHAPES, mutedMatcher, pinFilter, shapeFits }
if (typeof module === 'object') module.exports = curate
else window.curate = curate
