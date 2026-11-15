const $ = id => document.getElementById(id)
const tile = $('tile')
const front = $('front')
const layers = [$('layerA'), $('layerB')]
const saveButton = $('save')
const saveLabel = saveButton.querySelector('span')

// Boards only change as people pin to them; twice an hour keeps up without hammering Pinterest.
const REFRESH_MS = 30 * 60 * 1000
// A trackpad swipe fires dozens of wheel events; this keeps one swipe to roughly one flip.
const WHEEL_GAP_MS = 350
// Your home feed and searches are read off a Pinterest page that never ends, unlike boards.
const endless = () => settings.frame !== 'boards'
// What a status message calls the frame's current page.
const pageName = () => (settings.frame === 'search' ? `“${settings.search}”` : 'your home feed')

// The home feed arrives a screenful at a time. Asking for the next one this many pins before the
// end leaves time for its scroll and settle, even at the 10-second speed.
const HOME_LOW_WATER = 5

let settings
let savedIds = new Set()
let deck = []
let deckId = 0 // bumps when the deck is replaced, so a batch arriving late can tell it's stale
let index = -1
let current = null // the pin on screen; deck[index] runs ahead of it while the next image decodes
let visible = 0 // which of the two layers is showing
let flipTicket = 0
let timer = null
let hovering = false
let editing = false
let problems = [] // feed errors from the last load, shown on the edit face
let keeps = () => true // Curate's verdict on a pin, rebuilt whenever its settings or your saves change

function applySettings(s) {
  settings = { ...settings, ...s }
  document.documentElement.style.setProperty('--radius', `${settings.radius}px`)
  document.body.classList.toggle('feed', settings.mode === 'feed')
  keeps = curate.pinFilter(settings, savedIds)
  const auto = $('feedAuto')
  auto.classList.toggle('on', settings.feedAuto)
  auto.title = settings.feedAuto ? 'Stop scrolling on its own' : `Scroll your feed on its own, every ${settings.intervalSec} seconds`
  auto.setAttribute('aria-label', auto.title)
}

async function start() {
  applySettings(await api.getSettings())
  savedIds = new Set(await api.savedIds())
  keeps = curate.pinFilter(settings, savedIds)
  if (settings.dev) exposeDebug()
  setInterval(refresh, REFRESH_MS)
  if (settings.mode === 'frame') await showFrame()
}

// The way out of a status message, when there is one.
const EDIT = { label: 'Edit boards', run: () => edit() }
const SIGN_IN = { label: 'Sign in', run: () => api.setMode('feed') }
const RETRY = { label: 'Try again', run: () => showPage() }
const NEW_SEARCH = { label: 'New search', run: () => editSearch() }

function newDeck(pins) {
  deckId++
  deck = pins
  index = -1
  current = null
}

// The frame loads its pins the first time it's shown, so starting in live feed mode costs nothing.
async function showFrame() {
  if (deck.length) return schedule()
  if (endless()) return showPage()
  if (settings.sources.length === 0) return edit()
  const id = deckId
  showStatus('Loading pins…')
  const loaded = await api.loadFeeds(settings.sources)
  if (id !== deckId) return // switched to the home feed or a search while the boards loaded
  problems = loaded.problems
  if (loaded.pins.length === 0) return showStatus(problems.join('\n') || 'These boards have no pins yet.', EDIT)
  newDeck(shuffle(loaded.pins))
  await go(1)
}

// Each batch is shuffled because the feed clusters lookalikes: a run of kitchens, then of cats.
async function showPage() {
  newDeck([])
  const id = deckId
  showStatus(settings.frame === 'search' ? `Searching for “${settings.search}”…` : 'Loading your home feed…')
  let batch
  try {
    batch = await api.homeMore()
  } catch (err) {
    if (id === deckId) showStatus(`Couldn't load ${pageName()}.\n${ipcReason(err)}`, RETRY)
    return
  }
  if (id !== deckId) return
  if (!batch.signedIn) return showStatus(signInMessage(), SIGN_IN)
  if (batch.pins.length === 0) return showStatus(`No pins came up for ${pageName()}.`, settings.frame === 'search' ? NEW_SEARCH : RETRY)
  deck = shuffle(batch.pins)
  await go(1)
}

// Resolves to how many pins arrived. Callers share one request while it's in flight.
let topping = null
function topUp() {
  topping ??= (async () => {
    const id = deckId
    const batch = await api.homeMore()
    if (id !== deckId) return 0
    if (batch.signedIn) return deck.push(...shuffle(batch.pins)) && batch.pins.length
    // Signed out since (or the session expired): stop on the reason rather than loop the old pins.
    newDeck([])
    clearTimeout(timer)
    showStatus(signInMessage(), SIGN_IN)
    return 0
  })().finally(() => { topping = null })
  return topping
}

const signInMessage = () => (settings.frame === 'search' ? 'Sign in to Pinterest to search from here.' : 'Sign in to Pinterest to see your home feed here.')

// Pins still ahead in the home feed's deck that Curate lets through.
const keptAhead = () => deck.slice(index + 1).filter(keeps).length

async function refresh() {
  // The home feed is endless, so there's nothing to refetch; reloading its page brings Pinterest's
  // newest picks to the top of what's still to come. A search's top results are already shown.
  if (settings.frame === 'home') return api.homeReload()
  if (settings.frame === 'search') return
  if (settings.sources.length === 0 || deck.length === 0) return
  const id = deckId
  const loaded = await api.loadFeeds(settings.sources)
  problems = loaded.problems
  if (loaded.pins.length === 0 || id !== deckId) return
  // Keep the pin on screen where it is so the refresh doesn't jump.
  const rest = shuffle(loaded.pins.filter(p => p.id !== current?.id))
  deck = current ? [current, ...rest] : rest
  index = current ? 0 : -1
  if (!current) await go(1)
}

async function go(dir, topUps = 0) {
  const ticket = ++flipTicket
  clearTimeout(timer)
  const incoming = layers[1 - visible]
  let curated = 0 // pins passed over by Curate this flip
  for (let tries = 0; tries < deck.length; tries++) {
    index = (index + dir + deck.length) % deck.length
    if (!keeps(deck[index])) {
      curated++
      continue
    }
    // If the gif check fails (offline, timeout), show the still rather than skip the pin.
    const animated = await api.gifFor(deck[index].image).catch(() => null)
    if (ticket !== flipTicket) return
    const pin = animated ? { ...deck[index], image: animated } : deck[index]
    incoming.src = pin.image
    try {
      await incoming.decode()
    } catch {
      // A deleted pin's image 404s; skip it unless a newer flip has taken over this layer.
      if (ticket !== flipTicket) return
      continue
    }
    if (ticket !== flipTicket) return
    // Shape is only known once the image has decoded.
    if (!curate.shapeFits(settings.shape, incoming.naturalHeight / incoming.naturalWidth)) {
      curated++
      continue
    }
    api.fit(incoming.naturalHeight / incoming.naturalWidth)
    incoming.alt = pin.title
    layers[visible].classList.remove('shown')
    incoming.classList.add('shown')
    visible = 1 - visible
    current = pin
    front.title = pin.title ? `${pin.title}\nClick to open on Pinterest` : 'Click to open on Pinterest'
    $('status').hidden = true
    renderSaved()
    schedule()
    api.shown({ id: pin.id })
    if (endless() && keptAhead() < HOME_LOW_WATER) topUp()
    return
  }
  // The home feed and searches are endless, so a run Curate filtered out is answered with the next screenful.
  // Three screens with nothing kept is a sign the filters, not the feed, are the problem.
  if (endless() && curated && topUps < 3 && deck.length) {
    if (await topUp() && ticket === flipTicket) return go(dir, topUps + 1)
  }
  if (ticket !== flipTicket) return
  if (curated) return showStatus('Curate leaves nothing to show here.\nLoosen it from Curate in the right-click menu.')
  showStatus('None of these pins would load.', endless() ? RETRY : EDIT)
}

// After a Curate change, the pin on screen moves on if it no longer passes.
function recheckCurrent() {
  if (!current || settings.mode !== 'frame' || editing) return
  const ratio = layers[visible].naturalHeight / layers[visible].naturalWidth
  if (!keeps(current) || !curate.shapeFits(settings.shape, ratio)) go(1)
}

function schedule() {
  clearTimeout(timer)
  if (!hovering && !editing && settings.mode === 'frame' && deck.length > 1) timer = setTimeout(() => go(1), settings.intervalSec * 1000)
}

function renderSaved() {
  const saved = savedIds.has(current.id)
  $('savedMark').hidden = !saved
  saveButton.classList.toggle('saved', saved)
  saveLabel.textContent = saved ? 'Saved' : 'Save'
  saveButton.title = saved ? 'Show in folder' : 'Save to Pictures\\Pinframe'
}

// Returns { file } or { error } so the button and window.dbg read the same outcome.
async function save() {
  const pin = current
  if (!pin) return { error: 'No pin on screen' }
  if (savedIds.has(pin.id)) {
    await api.revealPin(pin.id)
    return { revealed: pin.id }
  }
  saveButton.disabled = true
  saveLabel.textContent = 'Saving…'
  let outcome
  try {
    outcome = { file: await api.savePin(pin) }
    savedIds.add(pin.id)
  } catch (err) {
    outcome = { error: ipcReason(err) }
    saveLabel.textContent = 'Failed'
    await new Promise(r => setTimeout(r, 2500))
  }
  saveButton.disabled = false
  if (current === pin) renderSaved()
  if (outcome.error) saveButton.title = outcome.error
  return outcome
}

// Electron prefixes errors that cross IPC; people only need the reason.
const ipcReason = err => err.message.replace(/^Error invoking remote method '[^']+': Error: /, '')

let statusAction = null
function showStatus(message, action = null) {
  $('statusText').textContent = message
  $('statusButton').hidden = !action
  $('statusButton').textContent = action?.label ?? ''
  statusAction = action
  $('status').hidden = false
}

function edit() {
  editing = true
  clearTimeout(timer)
  tile.classList.remove('muting', 'searching')
  $('sources').value = settings.sources.join('\n')
  $('problems').textContent = problems.join('\n')
  $('cancel').hidden = settings.sources.length === 0
  tile.classList.add('editing')
  setTimeout(() => $('sources').focus(), 450)
}

function editMuted() {
  editing = true
  clearTimeout(timer)
  $('muted').value = settings.mutedWords.join('\n')
  tile.classList.remove('searching')
  tile.classList.add('editing', 'muting')
  setTimeout(() => $('muted').focus(), 450)
}

function editSearch() {
  editing = true
  clearTimeout(timer)
  $('query').value = settings.search
  $('recent').replaceChildren(...settings.searches.map(q => Object.assign(document.createElement('option'), { value: q })))
  tile.classList.remove('muting')
  tile.classList.add('editing', 'searching')
  setTimeout(() => $('query').select(), 450)
}

function closeEdit() {
  editing = false
  tile.classList.remove('editing')
  // The muted words and search forms stay put until the flip back has finished, so they don't swap mid-turn.
  setTimeout(() => { if (!editing) tile.classList.remove('muting', 'searching') }, 450)
  schedule()
}

$('mute').addEventListener('submit', async e => {
  e.preventDefault()
  const words = $('muted').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  closeEdit()
  // The new settings come back through onSettings, which moves on from a pin they now mute.
  await api.setMuted(words)
})
$('muteCancel').addEventListener('click', closeEdit)
$('search').addEventListener('submit', e => {
  e.preventDefault()
  const query = $('query').value.trim()
  if (!query) return
  closeEdit()
  // The frame starts over on the new search when its settings come back through onSettings.
  api.setSearch(query)
})
$('searchCancel').addEventListener('click', closeEdit)
$('hidePin').addEventListener('click', () => { if (current) api.hidePin(current.id) })

$('boards').addEventListener('submit', async e => {
  e.preventDefault()
  const lines = $('sources').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  if (lines.length === 0) {
    $('problems').textContent = 'Add at least one board or profile.'
    return
  }
  const button = $('show')
  button.disabled = true
  button.textContent = 'Checking…'
  // Fetch before saving so a typo stays on this face with its reason instead of flipping to an empty tile.
  const loaded = await api.loadFeeds(lines)
  button.disabled = false
  button.textContent = 'Show pins'
  if (loaded.problems.length) {
    $('problems').textContent = loaded.problems.join('\n')
    return
  }
  if (loaded.pins.length === 0) {
    $('problems').textContent = 'These boards have no pins yet.'
    return
  }
  applySettings(await api.setSources(lines))
  problems = []
  newDeck(shuffle(loaded.pins))
  closeEdit()
  await go(1)
})

$('cancel').addEventListener('click', closeEdit)
$('statusButton').addEventListener('click', () => statusAction?.run())
$('prev').addEventListener('click', () => go(-1))
$('next').addEventListener('click', () => go(1))
saveButton.addEventListener('click', save)

document.body.addEventListener('mouseenter', () => { hovering = true; clearTimeout(timer) })
document.body.addEventListener('mouseleave', () => { hovering = false; schedule() })

$('feedBack').addEventListener('click', () => api.feedBack())
$('feedHome').addEventListener('click', () => api.feedHome())
$('feedAuto').addEventListener('click', () => api.setFeedAuto(!settings.feedAuto))
$('feedFrame').addEventListener('click', () => api.setMode('frame'))

document.addEventListener('keydown', e => {
  if (settings.mode === 'feed') return
  if (editing) {
    if (e.key === 'Escape' && (settings.sources.length || tile.classList.contains('muting') || tile.classList.contains('searching'))) closeEdit()
    return
  }
  if (e.key === 'ArrowRight') go(1)
  if (e.key === 'ArrowLeft') go(-1)
})

let lastWheel = 0
front.addEventListener('wheel', e => {
  if (!current || e.timeStamp - lastWheel < WHEEL_GAP_MS) return
  lastWheel = e.timeStamp
  go(e.deltaY > 0 ? 1 : -1)
}, { passive: true })

// The grip resizes the live feed. Screen deltas, like the drag below, so the numbers stay right
// while the window grows under the pointer.
const grip = $('grip')
grip.addEventListener('pointerdown', e => {
  if (e.button !== 0) return
  const sx = e.screenX
  const sy = e.screenY
  grip.setPointerCapture(e.pointerId)
  api.resizeStart()
  const move = ev => api.resizeMove(ev.screenX - sx, ev.screenY - sy)
  const end = () => {
    grip.removeEventListener('pointermove', move)
    grip.removeEventListener('pointerup', end)
    grip.removeEventListener('pointercancel', end)
    api.resizeEnd()
  }
  grip.addEventListener('pointermove', move)
  grip.addEventListener('pointerup', end)
  grip.addEventListener('pointercancel', end)
})

// Press and drag anywhere on the tile, either face, moves the widget; press and release in place
// on the pin opens it.
tile.addEventListener('pointerdown', e => {
  if (e.button !== 0 || e.target.closest('button, textarea, input, .grip')) return
  const sx = e.screenX
  const sy = e.screenY
  let moved = false
  const onPin = !editing && front.contains(e.target)
  tile.setPointerCapture(e.pointerId)
  api.dragStart()
  const move = ev => {
    const dx = ev.screenX - sx
    const dy = ev.screenY - sy
    if (!moved && Math.hypot(dx, dy) < 4) return
    moved = true
    api.dragMove(dx, dy)
  }
  const end = ev => {
    tile.removeEventListener('pointermove', move)
    tile.removeEventListener('pointerup', end)
    tile.removeEventListener('pointercancel', end)
    api.dragEnd()
    if (ev.type === 'pointerup' && !moved && onPin && current && $('status').hidden) api.openPin(current.link)
  }
  tile.addEventListener('pointermove', move)
  tile.addEventListener('pointerup', end)
  tile.addEventListener('pointercancel', end)
})

window.addEventListener('contextmenu', e => {
  if (e.target.closest('textarea, input')) return
  e.preventDefault()
  const onPin = settings.mode === 'frame' && !editing && current && $('status').hidden
  api.showMenu(onPin ? current.id : null)
})

api.onEdit(edit)
api.onMute(editMuted)
api.onSearch(editSearch)
api.onSettings(s => {
  const was = { mode: settings.mode, frame: settings.frame, search: settings.search }
  applySettings(s)
  if (settings.mode !== 'frame') return schedule()
  // Boards pick up where they were. The home feed's or search's page closed when the frame left it
  // (or the search changed), so it starts over from a fresh page.
  const newSearch = settings.frame === 'search' && was.search !== settings.search
  if (was.frame !== settings.frame || newSearch || (was.mode === 'feed' && endless())) newDeck([])
  if (was.mode === 'feed' || was.frame !== settings.frame || newSearch) showFrame()
  else {
    schedule()
    recheckCurrent()
  }
})
api.onFeedState(({ canGoBack }) => { $('feedBack').disabled = !canGoBack })

// Saves made from the feed's right-click menu report here, since the feed page is Pinterest's.
let titleTimer = null
api.onSaved(({ id, error }) => {
  if (!error) savedIds.add(id)
  $('feedTitle').textContent = error ? `Couldn't save: ${error}` : 'Saved to Pictures\\Pinframe'
  clearTimeout(titleTimer)
  titleTimer = setTimeout(() => { $('feedTitle').textContent = 'Home feed' }, 2500)
})

function shuffle(list) {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function exposeDebug() {
  window.dbg = {
    state: () => ({
      mode: settings.mode,
      frame: settings.frame,
      feedTitle: $('feedTitle').textContent,
      sources: settings.sources,
      search: settings.search,
      pins: deck.length,
      deck: deck.map(p => p.id),
      index,
      current,
      saved: current ? savedIds.has(current.id) : false,
      ratio: layers[visible].naturalHeight / layers[visible].naturalWidth,
      editing,
      muting: tile.classList.contains('muting'),
      searching: tile.classList.contains('searching'),
      hovering,
      curate: { hidden: settings.hidden.length, mutedWords: settings.mutedWords, skipSaved: settings.skipSaved, shape: settings.shape },
      status: $('status').hidden ? null : $('statusText').textContent,
    }),
    next: () => go(1),
    prev: () => go(-1),
    save,
    edit,
    editMuted,
    editSearch,
    hide: () => current && api.hidePin(current.id),
    kept: () => deck.filter(keeps).length,
    titles: () => deck.map(p => p.title),
    hover: on => document.body.classList.toggle('hover', on),
  }
}

start()
