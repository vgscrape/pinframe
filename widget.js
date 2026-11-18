const $ = id => document.getElementById(id)
const tile = $('tile')
const front = $('front')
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
// Pinterest's picture tags are asked for this many pins ahead, so hiding's lessons apply to a pin
// before it's on screen rather than after.
const TAGS_AHEAD = 3
// Chips under a single pin; the rest are in the right-click menu's Mute list.
const TAGS_SHOWN = 6

let settings
let savedIds = new Set()
// A cell is one picture slot: the single frame, or one of the grid's four. Each crossfades
// between its own two layers and draws from a deck.
const single = { el: front, layers: [$('layerA'), $('layerB')], savedMark: $('savedMark'), visible: 0, current: null, ticket: 0, deck: null }
const gridCells = [...Array(4)].map(() => {
  const el = $('cellTemplate').content.firstElementChild.cloneNode(true)
  $('grid').append(el)
  return { el, layers: [...el.querySelectorAll('.layer')], savedMark: el.querySelector('.saved-mark'), visible: 0, current: null, ticket: 0, deck: null }
})
let focus = single // the cell the pointer was last over: what Save, Hide, the wheel and the menu act on
let allPins = [] // everything loaded, before it's split into decks
let decks = [] // { pins, index }: one shared deck, or one per source when each square has its own
let deckId = 0 // bumps when the decks are replaced, so a batch arriving late can tell it's stale
let gridTurn = 0 // which square flips next
let timer = null
let hovering = false
let editing = false
let gaming = false // a fullscreen game is in front, see api.onGaming
let problems = [] // feed errors from the last load, shown on the edit face
// Curate's verdict on a pin, rebuilt whenever its settings or your saves change. keeps rolls the
// dice for pins hiding has pushed down; keepsSure doesn't, for counting and rechecking.
let keeps = () => true
let keepsSure = () => true

// Words on a big share of what's loaded (art, on an art feed) say nothing about what kind of
// picture it is, so hiding neither learns them nor holds them against a pin.
let common = new Set()
function rebuildFilters() {
  common = curate.commonWords(allPins)
  keeps = curate.pinFilter(settings, savedIds, Math.random, common)
  keepsSure = curate.pinFilter(settings, savedIds, () => 1, common)
}

const grid = () => settings.mode === 'frame' && settings.layout === 'grid'
const cells = () => (grid() ? gridCells : [single])
const current = () => focus.current

function applySettings(s) {
  settings = { ...settings, ...s }
  document.documentElement.style.setProperty('--radius', `${settings.radius}px`)
  document.body.classList.toggle('feed', settings.mode === 'feed')
  document.body.classList.toggle('four', grid())
  if (!cells().includes(focus)) focus = cells()[0]
  rebuildFilters()
  const auto = $('feedAuto')
  auto.classList.toggle('on', settings.feedAuto)
  auto.title = settings.feedAuto ? 'Stop scrolling on its own' : `Scroll your feed on its own, every ${settings.intervalSec} seconds`
  auto.setAttribute('aria-label', auto.title)
}

async function start() {
  applySettings(await api.getSettings())
  savedIds = new Set(await api.savedIds())
  applySettings({})
  if (settings.dev) exposeDebug()
  setInterval(refresh, REFRESH_MS)
  if (settings.mode === 'frame') await showFrame()
}

// The way out of a status message, when there is one.
const EDIT = { label: 'Edit sources', run: () => edit() }
const SIGN_IN = { label: 'Sign in', run: () => api.setMode('feed') }
const RETRY = { label: 'Try again', run: () => showPage() }
const NEW_SEARCH = { label: 'New search', run: () => editSearch() }

// Splits allPins into decks for the layout: per source when each square has its own (boards
// only; the home feed and a search are one source), otherwise one deck everything shares.
function buildDecks() {
  if (grid() && settings.gridMix === 'sources' && !endless()) {
    const bySource = new Map()
    for (const pin of allPins) bySource.set(pin.source, [...(bySource.get(pin.source) ?? []), pin])
    decks = [...bySource.values()].map(pins => ({ pins: shuffle(pins), index: -1 }))
  } else {
    decks = [{ pins: shuffle(allPins), index: -1 }]
  }
  if (decks.length === 0) decks = [{ pins: [], index: -1 }]
  // Fewer sources than squares: they take turns, so two squares can follow one source.
  gridCells.forEach((cell, i) => { cell.deck = decks[i % decks.length] })
  single.deck = decks[0]
}

function newDeck(pins) {
  deckId++
  allPins = pins
  rebuildFilters()
  buildDecks()
  for (const cell of [single, ...gridCells]) {
    cell.current = null
    cell.layers.forEach(l => l.classList.remove('shown'))
  }
}

// Fills every cell on screen: one flip for the single frame, four for the grid.
async function fill() {
  for (const cell of cells()) await go(cell, 1)
}

// The frame loads its pins the first time it's shown, so starting in live feed mode costs nothing.
async function showFrame() {
  if (allPins.length) {
    if (cells().some(c => !c.current)) return fill()
    return schedule()
  }
  if (endless()) return showPage()
  if (settings.sources.length === 0) return edit()
  const id = deckId
  showStatus('Loading pins…')
  const loaded = await api.loadFeeds(settings.sources)
  if (id !== deckId) return // switched to the home feed or a search while the boards loaded
  problems = loaded.problems
  if (loaded.pins.length === 0) return showStatus(problems.join('\n') || 'These sources have nothing to show yet.', EDIT)
  newDeck(loaded.pins)
  await fill()
}

// The home feed and searches carry no source or tags from the page; give them one source.
const fromPage = pins => pins.map(p => ({ ...p, source: settings.frame === 'search' ? `search: ${settings.search}` : 'home feed', tags: [] }))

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
  allPins = fromPage(batch.pins)
  rebuildFilters()
  decks[0].pins = shuffle(allPins)
  await fill()
}

// Resolves to how many pins arrived. Callers share one request while it's in flight.
let topping = null
function topUp() {
  topping ??= (async () => {
    const id = deckId
    const batch = await api.homeMore()
    if (id !== deckId) return 0
    if (batch.signedIn) {
      const pins = fromPage(batch.pins)
      allPins.push(...pins)
      decks[0].pins.push(...shuffle(pins))
      return pins.length
    }
    // Signed out since (or the session expired): stop on the reason rather than loop the old pins.
    newDeck([])
    clearTimeout(timer)
    showStatus(signInMessage(), SIGN_IN)
    return 0
  })().finally(() => { topping = null })
  return topping
}

const signInMessage = () => (settings.frame === 'search' ? 'Sign in to Pinterest to search from here.' : 'Sign in to Pinterest to see your home feed here.')

// Pins still ahead in a deck that Curate lets through.
const keptAhead = deck => deck.pins.slice(deck.index + 1).filter(keepsSure).length

async function refresh() {
  if (gaming) return
  // The home feed is endless, so there's nothing to refetch; reloading its page brings Pinterest's
  // newest picks to the top of what's still to come. A search's top results are already shown.
  if (settings.frame === 'home') return api.homeReload()
  if (settings.frame === 'search') return
  if (settings.sources.length === 0 || allPins.length === 0) return
  const id = deckId
  const loaded = await api.loadFeeds(settings.sources)
  problems = loaded.problems
  if (loaded.pins.length === 0 || id !== deckId) return
  allPins = loaded.pins
  rebuildFilters()
  // Squares keep what they show; their next flip draws from the new decks.
  buildDecks()
  // Keep the single pin on screen where it is so the refresh doesn't jump.
  if (!grid() && single.current) {
    single.deck.pins = [single.current, ...single.deck.pins.filter(p => p.id !== single.current.id)]
    single.deck.index = 0
  }
  if (cells().some(c => !c.current)) await fill()
}

// Pinterest's picture tags, for pins that have them (numeric ids). They land on the pin object
// itself, so every deck holding it sees them. A picture already on screen that its tags now rule
// out (a meme, a muted tag) moves on.
const tagLoads = new Map() // pin id -> the request for its tags
function loadTags(pin) {
  if (!/^\d+$/.test(pin.id)) return Promise.resolve()
  if (!tagLoads.has(pin.id)) {
    tagLoads.set(pin.id, api.tagsFor(pin.id).then(tags => {
      pin.tags = [...new Set([...(pin.tags ?? []), ...tags])]
      if (single.current === pin) renderTags()
      for (const cell of cells()) if (cell.current === pin && !keepsSure(pin)) go(cell, 1)
    }, () => { tagLoads.delete(pin.id) }))
  }
  return tagLoads.get(pin.id)
}
// How long a flip waits for a pin's tags before judging it without them. Tags are fetched a second
// apart and asked for a few pins ahead, so they're usually in hand already.
const TAG_WAIT_MS = 1500

async function go(cell, dir, topUps = 0) {
  const ticket = ++cell.ticket
  clearTimeout(timer)
  const deck = cell.deck
  const incoming = cell.layers[1 - cell.visible]
  // In the grid, a pin already in another square waits its turn.
  const elsewhere = new Set(cells().filter(c => c !== cell).map(c => c.current?.id))
  let curated = 0 // pins passed over by Curate this flip
  for (let tries = 0; tries < deck.pins.length; tries++) {
    deck.index = (deck.index + dir + deck.pins.length) % deck.pins.length
    const pin = deck.pins[deck.index]
    if (elsewhere.has(pin.id)) continue
    await Promise.race([loadTags(pin), new Promise(r => setTimeout(r, TAG_WAIT_MS))])
    if (ticket !== cell.ticket) return
    if (!keeps(pin)) {
      curated++
      continue
    }
    // If the gif check fails (offline, timeout), show the still rather than skip the pin.
    const animated = await api.gifFor(pin.image).catch(() => null)
    if (ticket !== cell.ticket) return
    incoming.src = animated ?? pin.image
    try {
      await incoming.decode()
    } catch {
      // A deleted pin's image 404s; skip it unless a newer flip has taken over this layer.
      if (ticket !== cell.ticket) return
      continue
    }
    if (ticket !== cell.ticket) return
    const ratio = incoming.naturalHeight / incoming.naturalWidth
    // Shape is only known once the image has decoded.
    if (!curate.shapeFits(settings.shape, ratio)) {
      curated++
      continue
    }
    if (cell === single) api.fit(ratio)
    incoming.alt = pin.title
    cell.layers[cell.visible].classList.remove('shown')
    incoming.classList.add('shown')
    cell.visible = 1 - cell.visible
    cell.current = pin
    const site = /reddit\.com/.test(pin.link) ? 'Reddit' : /deviantart\.com/.test(pin.link) ? 'DeviantArt' : /tumblr\.com/.test(pin.link) ? 'Tumblr' : /bsky\.app/.test(pin.link) ? 'Bluesky' : 'Pinterest'
    cell.el.title = `${pin.title ? `${pin.title}\n` : ''}${pin.source ? `From ${pin.source}\n` : ''}Click to open on ${site}`
    $('status').hidden = true
    renderSaved(cell)
    if (cell === single) renderTags()
    loadTags(pin)
    for (let i = 1; i <= TAGS_AHEAD; i++) loadTags(deck.pins[(deck.index + i) % deck.pins.length])
    schedule()
    api.shown({ id: pin.id })
    if (endless() && keptAhead(deck) < HOME_LOW_WATER) topUp()
    return
  }
  // The home feed and searches are endless, so a run Curate filtered out is answered with the next screenful.
  // Three screens with nothing kept is a sign the filters, not the feed, are the problem.
  if (endless() && curated && topUps < 3 && deck.pins.length) {
    if (await topUp() && ticket === cell.ticket) return go(cell, dir, topUps + 1)
  }
  if (ticket !== cell.ticket) return
  schedule()
  // A grid square that comes up empty keeps its picture; the status is for when nothing shows at all.
  if (grid() && cells().some(c => c.current)) return
  if (curated) return showStatus('Curate leaves nothing to show here.\nLoosen it from Curate in the right-click menu.')
  showStatus('None of these pins would load.', endless() ? RETRY : EDIT)
}

// After a Curate change, any picture on screen that no longer passes moves on.
function recheckCurrent() {
  if (settings.mode !== 'frame' || editing) return
  for (const cell of cells()) {
    if (!cell.current) continue
    const layer = cell.layers[cell.visible]
    if (!keepsSure(cell.current) || !curate.shapeFits(settings.shape, layer.naturalHeight / layer.naturalWidth)) go(cell, 1)
  }
}

// One picture changes each interval: the single pin, or the grid's squares in turn.
function schedule() {
  clearTimeout(timer)
  timer = null
  if (gaming || hovering || editing || settings.mode !== 'frame' || allPins.length < 2) return
  timer = setTimeout(() => {
    if (!grid()) return go(single, 1)
    go(gridCells[gridTurn], 1)
    gridTurn = (gridTurn + 1) % gridCells.length
  }, settings.intervalSec * 1000)
}

function renderSaved(cell) {
  const saved = savedIds.has(cell.current.id)
  cell.savedMark.hidden = !saved
  if (cell !== single) return
  saveButton.classList.toggle('saved', saved)
  saveLabel.textContent = saved ? 'Saved' : 'Save'
  saveButton.title = saved ? 'Show in folder' : 'Save to Pictures\\Pinframe'
}

function renderTags() {
  const pin = single.current
  const tags = pin ? [...new Set(pin.tags ?? [])].slice(0, TAGS_SHOWN) : []
  $('tags').replaceChildren(...tags.map(tag => {
    const chip = Object.assign(document.createElement('button'), { className: 'tag', textContent: tag, title: `Mute “${tag}”` })
    chip.addEventListener('click', () => api.muteTag(tag))
    return chip
  }))
}

// Returns { file } or { error } so the button and window.dbg read the same outcome.
async function save(cell = focus) {
  const pin = cell.current
  if (!pin) return { error: 'No pin on screen' }
  if (savedIds.has(pin.id)) {
    await api.revealPin(pin.id)
    return { revealed: pin.id }
  }
  const label = cell === single
  if (label) {
    saveButton.disabled = true
    saveLabel.textContent = 'Saving…'
  }
  let outcome
  try {
    outcome = { file: await api.savePin(curate.withoutCommon(pin, common)) }
    savedIds.add(pin.id)
  } catch (err) {
    outcome = { error: ipcReason(err) }
    if (label) {
      saveLabel.textContent = 'Failed'
      await new Promise(r => setTimeout(r, 2500))
    }
  }
  if (label) saveButton.disabled = false
  if (cell.current === pin) renderSaved(cell)
  if (label && outcome.error) saveButton.title = outcome.error
  return outcome
}

const hide = (cell = focus) => { if (cell.current) api.hidePin(curate.withoutCommon(cell.current, common)) }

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
$('hidePin').addEventListener('click', () => hide(single))
for (const cell of gridCells) {
  cell.el.addEventListener('pointerenter', () => { focus = cell })
  cell.el.querySelector('.hide-pin').addEventListener('click', () => hide(cell))
  cell.el.querySelector('.cell-save').addEventListener('click', () => save(cell))
}

$('boards').addEventListener('submit', async e => {
  e.preventDefault()
  const lines = $('sources').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  if (lines.length === 0) {
    $('problems').textContent = 'Add at least one source.'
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
    $('problems').textContent = 'These sources have nothing to show yet.'
    return
  }
  applySettings(await api.setSources(lines))
  problems = []
  newDeck(loaded.pins)
  closeEdit()
  await fill()
})

$('cancel').addEventListener('click', closeEdit)
$('statusButton').addEventListener('click', () => statusAction?.run())
$('prev').addEventListener('click', () => go(single, -1))
$('next').addEventListener('click', () => go(single, 1))
saveButton.addEventListener('click', () => save(single))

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
  if (e.key === 'ArrowRight') go(focus, 1)
  if (e.key === 'ArrowLeft') go(focus, -1)
})

let lastWheel = 0
front.addEventListener('wheel', e => {
  if (!current() || e.timeStamp - lastWheel < WHEEL_GAP_MS) return
  lastWheel = e.timeStamp
  go(focus, e.deltaY > 0 ? 1 : -1)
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
  const cell = gridCells.find(c => c.el.contains(e.target)) ?? single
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
    if (ev.type === 'pointerup' && !moved && onPin && cell.current && $('status').hidden) api.openPin(cell.current.link)
  }
  tile.addEventListener('pointermove', move)
  tile.addEventListener('pointerup', end)
  tile.addEventListener('pointercancel', end)
})

window.addEventListener('contextmenu', e => {
  if (e.target.closest('textarea, input')) return
  e.preventDefault()
  const cell = gridCells.find(c => c.el.contains(e.target)) ?? single
  const onPin = settings.mode === 'frame' && !editing && cells().includes(cell) && cell.current && $('status').hidden
  api.showMenu(onPin ? cell.current : null)
})

api.onEdit(edit)
api.onMute(editMuted)
api.onSearch(editSearch)
api.onSettings(s => {
  const was = { mode: settings.mode, frame: settings.frame, search: settings.search, layout: settings.layout, gridMix: settings.gridMix }
  applySettings(s)
  if (settings.mode !== 'frame') return schedule()
  // A new layout re-deals what's loaded: the squares, or the single frame, start fresh from it.
  if (was.layout !== settings.layout || was.gridMix !== settings.gridMix) {
    buildDecks()
    for (const cell of cells()) cell.current = null
    if (allPins.length) return fill()
  }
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
// A fullscreen game is in front (main watches for it): no flips, no refreshes, and an animated pin
// shows its still, since a GIF repaints the widget every frame it plays.
api.onGaming(on => {
  gaming = on
  for (const cell of [single, ...gridCells]) {
    const layer = cell.layers[cell.visible]
    if (on && cell.current && layer.src !== cell.current.image) {
      cell.stilled = { pin: cell.current, layer, src: layer.src }
      layer.src = cell.current.image
    } else if (!on && cell.stilled) {
      // Only if the same pin is still showing in the same layer.
      const { pin, layer: was, src } = cell.stilled
      if (cell.current === pin && was === layer) layer.src = src
      cell.stilled = null
    }
  }
  schedule()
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
      pins: allPins.length,
      deck: focus.deck?.pins.map(p => p.id) ?? [],
      index: focus.deck?.index ?? -1,
      current: current(),
      saved: current() ? savedIds.has(current().id) : false,
      ratio: focus.layers[focus.visible].naturalHeight / focus.layers[focus.visible].naturalWidth,
      layout: settings.layout,
      gridMix: settings.gridMix,
      decks: decks.length,
      cells: cells().map(c => (c.current ? { id: c.current.id, source: c.current.source } : null)),
      tags: [...$('tags').children].map(el => el.textContent),
      editing,
      muting: tile.classList.contains('muting'),
      searching: tile.classList.contains('searching'),
      hovering,
      gaming,
      flipQueued: timer !== null,
      curate: { hidden: settings.hidden.length, mutedWords: settings.mutedWords, skipSaved: settings.skipSaved, skipMemes: settings.skipMemes, shape: settings.shape, taste: settings.taste },
      status: $('status').hidden ? null : $('statusText').textContent,
    }),
    next: () => go(focus, 1),
    prev: () => go(focus, -1),
    focus: i => { focus = cells()[i] },
    save,
    edit,
    editMuted,
    editSearch,
    closeEdit,
    hide: () => hide(),
    kept: () => allPins.filter(keepsSure).length,
    titles: () => allPins.map(p => p.title),
    hover: on => document.body.classList.toggle('hover', on),
    // Loads these sources as the edit face's Show pins would, without checking them first.
    useSources: async lines => {
      applySettings(await api.setSources(lines))
      const loaded = await api.loadFeeds(lines)
      problems = loaded.problems
      newDeck(loaded.pins)
      await fill()
      return { pins: loaded.pins.length, problems, bySource: Object.fromEntries([...new Set(loaded.pins.map(p => p.source))].map(s => [s, loaded.pins.filter(p => p.source === s).length])) }
    },
    // Whether each square's picture actually decoded (an image the page's CSP blocks never does).
    decoded: () => cells().map(c => c.layers[c.visible].naturalWidth > 0),
  }
}

start()
