const { app, BrowserWindow, WebContentsView, ipcMain, Menu, Tray, nativeImage, net, screen, session, shell } = require('electron')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { PIN_ID, toFeed, blueskyFeedUrl, parseSource, saveCandidates, gifOriginal, savedName, idFromSavedName } = require('./feed')
const { classifyNavigation, pinFromImage, pinsFromGrid } = require('./live')
const { iconPixels } = require('./icon')
const { SHAPES, learn } = require('./curate')
const { watchGames } = require('./gamewatch')

// Each size is an area, given as the 2:3 tile that has it; the names follow iOS's widget sizes.
// The tile takes each pin's own proportions at that area, so a landscape pin gets wider
// instead of shrinking to a strip.
// Extra large is iOS's iPad-only size, scaled by the same step as medium to large.
const SIZES = { small: [160, 240], medium: [220, 330], large: [300, 450], xlarge: [400, 600] }
const SIZE_NAMES = { small: 'Small', medium: 'Medium', large: 'Large', xlarge: 'Extra large' }
// Height/width limits: past these a panorama or a long infographic pin would become a sliver.
const RATIO_RANGE = [0.5, 2.2]
// The live feed is a scrolling page, so it gets taller sizes of its own.
const FEED_SIZES = { small: [300, 460], medium: [360, 560], large: [440, 680], xlarge: [540, 840] }
// Pinterest's desktop layout overflows below about this many CSS px, and its grid fits two
// columns from here. The page is zoomed so the view shows at least this width.
const FEED_CSS_WIDTH = 540
// Zoom grows with the widget's width up to here, which takes Pinterest's sign-in QR code from 62px
// at medium to 144px, big enough for a phone to read. Wider than that, Pinterest adds columns instead.
const FEED_MAX_ZOOM = 1.5
const FEED_MIN = [280, 360] // smallest tile you can resize the feed to
const FEED_BAR = 36 // must match .feedbar height in widget.css
// The feed page sits inset in the ink tile like a photo in a mat: a native view can only round
// all four corners alike, and this way its top corners read as part of the frame. The bottom
// edge is deeper to hold the resize grip.
const MAT = 6
const FEED_FOOT = 16 // must match .grip's strip in widget.css
const FEED_HOME = 'https://www.pinterest.com/'
// Transparent margin around the tile for its CSS shadow: frameless transparent windows get no OS
// shadow. --pad in widget.css must match.
const PAD = 14
// Recent searches kept for the menu and the search form's suggestions.
const RECENT_SEARCHES = 6
const INTERVALS = [[10, '10 seconds'], [30, '30 seconds'], [120, '2 minutes'], [600, '10 minutes']]
// frame is what the photo frame shows: 'home' for your home feed, 'search' for Pinterest's results
// for search, 'boards' for the sources list. searches is your recent searches, newest first.
// feedBox is the feed tile's [width, height] after you resize it; null means the size preset.
// feedAuto scrolls the live feed on its own every intervalSec.
// Curate: hidden is pin ids you hid, oldest first; mutedWords skip pins whose title mentions them;
// skipSaved leaves out pins already in your saved folder; skipMemes leaves out pins whose tags or
// title call them memes, quotes or tweets (on unless you turn it off); shape is 'any', 'portrait' or 'landscape';
// taste is what hiding and saving taught it, tag -> points (see curate.js).
// layout 'grid' shows four at once; gridMix 'sources' gives each square its own source, 'mixed'
// draws all four from one shuffled deck.
const DEFAULTS = {
  mode: 'frame', frame: 'boards', sources: [], search: '', searches: [], size: 'medium', feedBox: null, feedAuto: false, intervalSec: 30, onTop: false, x: null, y: null,
  hidden: [], mutedWords: [], skipSaved: false, skipMemes: true, shape: 'any', taste: {}, layout: 'single', gridMix: 'mixed',
}
// The grid is a square holding about twice the size's area, so each square is half a single pin.
const GRID_AREA = 2
const SHAPE_NAMES = { any: 'Any shape', portrait: 'Portrait and square', landscape: 'Landscape and square' }
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }

const flag = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const probe = flag('probe')
if (probe) {
  // Probes run against a throwaway profile so they never touch your boards, position or saves.
  const dir = path.join(app.getPath('temp'), 'pinframe-probe')
  fs.rmSync(dir, { recursive: true, force: true })
  app.setPath('userData', dir)
  // The probe window opens behind whatever you have open, and Chromium stops drawing windows Windows
  // reports as covered, which left the feed blank in snaps. Probes only; the widget keeps the saving.
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
}
// Your Pinterest login lives in its own persistent session; probes get an in-memory one.
const FEED_PARTITION = probe ? 'pinterest-probe' : 'persist:pinterest'

const events = new EventEmitter()
const gifs = new Map() // pin image -> its animated original, or null when it has none
let win, tray, feed, settings
let ratio = 1.5 // height/width of the pin on screen
let resizeTimer = null

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json')
const saveDir = () => flag('save-dir') ?? (probe ? path.join(app.getPath('userData'), 'saved') : path.join(app.getPath('pictures'), 'Pinframe'))
const openExternal = url => (probe ? events.emit('open', url) : shell.openExternal(url))

const strings = list => (Array.isArray(list) ? list.filter(s => typeof s === 'string') : [])

function loadSettings() {
  let stored
  try {
    stored = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return { ...DEFAULTS }
    throw err
  }
  return {
    ...DEFAULTS,
    ...stored,
    mode: stored.mode === 'feed' ? 'feed' : 'frame',
    frame: stored.frame === 'home' || (stored.frame === 'search' && typeof stored.search === 'string' && stored.search) ? stored.frame : 'boards',
    search: typeof stored.search === 'string' ? stored.search : '',
    searches: strings(stored.searches).slice(0, RECENT_SEARCHES),
    feedAuto: stored.feedAuto === true,
    sources: Array.isArray(stored.sources) ? stored.sources.filter(s => typeof s === 'string') : [],
    size: stored.size in SIZES ? stored.size : DEFAULTS.size,
    feedBox: Array.isArray(stored.feedBox) && stored.feedBox.length === 2 && stored.feedBox.every(Number.isFinite) ? stored.feedBox : null,
    intervalSec: INTERVALS.some(([sec]) => sec === stored.intervalSec) ? stored.intervalSec : DEFAULTS.intervalSec,
    hidden: strings(stored.hidden),
    mutedWords: strings(stored.mutedWords),
    skipSaved: stored.skipSaved === true,
    skipMemes: stored.skipMemes !== false,
    shape: SHAPES.includes(stored.shape) ? stored.shape : DEFAULTS.shape,
    taste: stored.taste && typeof stored.taste === 'object'
      ? Object.fromEntries(Object.entries(stored.taste).filter(([, w]) => Number.isFinite(w))) : {},
    layout: stored.layout === 'grid' ? 'grid' : 'single',
    gridMix: stored.gridMix === 'sources' ? 'sources' : 'mixed',
  }
}

function saveSettings(patch) {
  settings = { ...settings, ...patch }
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2))
}

// The corner radius follows the size setting, not each pin's shape, so it holds steady between flips.
const radius = () => Math.round(SIZES[settings.size][0] * 0.12)

const rendererSettings = () => ({
  mode: settings.mode,
  frame: settings.frame,
  feedAuto: settings.feedAuto,
  sources: settings.sources,
  search: settings.search,
  searches: settings.searches,
  intervalSec: settings.intervalSec,
  hidden: settings.hidden,
  mutedWords: settings.mutedWords,
  skipSaved: settings.skipSaved,
  skipMemes: settings.skipMemes,
  shape: settings.shape,
  taste: settings.taste,
  layout: settings.layout,
  gridMix: settings.gridMix,
  radius: radius(),
  dev: !app.isPackaged,
})

function windowFor(size, r) {
  const [w, h] = SIZES[size]
  const clamped = Math.min(Math.max(r, RATIO_RANGE[0]), RATIO_RANGE[1])
  return { width: Math.round(Math.sqrt((w * h) / clamped)) + PAD * 2, height: Math.round(Math.sqrt(w * h * clamped)) + PAD * 2 }
}

function windowSize() {
  if (settings.mode === 'frame' && settings.layout === 'grid') {
    const [w, h] = SIZES[settings.size]
    const side = Math.round(Math.sqrt(w * h * GRID_AREA)) + PAD * 2
    return { width: side, height: side }
  }
  if (settings.mode === 'frame') return windowFor(settings.size, ratio)
  const [w, h] = settings.feedBox ?? FEED_SIZES[settings.size]
  return { width: w + PAD * 2, height: h + PAD * 2 }
}

function startPosition({ width, height }) {
  const { x, y } = settings
  const onSomeDisplay = x !== null && screen.getAllDisplays().some(({ workArea: a }) =>
    x + width / 2 >= a.x && x + width / 2 <= a.x + a.width && y + height / 2 >= a.y && y + height / 2 <= a.y + a.height)
  if (onSomeDisplay) return { x, y }
  // First run: top-right corner, the tile's edge 24px in from the work area.
  const a = screen.getPrimaryDisplay().workArea
  return { x: a.x + a.width - 24 - width + PAD, y: a.y + 24 - PAD }
}

// Keep the corner nearest the screen's corner fixed, so a widget parked bottom-right grows up
// and left instead of off screen.
function anchored(from, { width, height }) {
  const a = screen.getDisplayMatching(from).workArea
  const right = from.x + from.width / 2 > a.x + a.width / 2
  const bottom = from.y + from.height / 2 > a.y + a.height / 2
  const x = right ? from.x + from.width - width : from.x
  const y = bottom ? from.y + from.height - height : from.y
  return {
    x: Math.min(Math.max(x, a.x - PAD), a.x + a.width - width + PAD),
    y: Math.min(Math.max(y, a.y - PAD), a.y + a.height - height + PAD),
    width,
    height,
  }
}

// Windows ignores setBounds' animate flag, so step it here. 240ms finishes well inside the
// 700ms crossfade, so the frame has its new shape before the old pin has faded.
function resizeTo(to, ms = 240) {
  clearInterval(resizeTimer)
  const from = win.getBounds()
  const t0 = Date.now()
  resizeTimer = setInterval(() => {
    const t = Math.min((Date.now() - t0) / ms, 1)
    const eased = 1 - (1 - t) ** 3
    const at = k => Math.round(from[k] + (to[k] - from[k]) * eased)
    win.setBounds({ x: at('x'), y: at('y'), width: at('width'), height: at('height') })
    layoutFeed()
    if (t < 1) return
    clearInterval(resizeTimer)
    saveSettings({ x: to.x, y: to.y })
  }, 16)
}

function setSize(size) {
  saveSettings({ size, feedBox: null })
  resizeTo(anchored(win.getBounds(), windowSize()))
  win.webContents.send('widget:settings', rendererSettings())
}

function setMode(mode, frame = settings.frame) {
  if (mode === settings.mode && frame === settings.frame) return
  saveSettings({ mode, frame })
  showFeed(mode === 'feed')
  // The hidden page reads either your home feed or a search, so any switch closes it; coming back
  // loads it fresh, which also picks up a sign-in made in the live feed meanwhile.
  closeHome()
  scheduleFeedScroll()
  resizeTo(anchored(win.getBounds(), windowSize()))
  win.webContents.send('widget:settings', rendererSettings())
}

// ---- the live feed ----

function feedView() {
  if (feed) return feed
  feed = new WebContentsView({ webPreferences: { partition: FEED_PARTITION, zoomFactor: feedZoom() } })
  const wc = feed.webContents
  // Chromium resets zoom when a page commits, so put it back after each navigation.
  wc.on('did-navigate', () => wc.setZoomFactor(feedZoom()))
  wc.setWindowOpenHandler(({ url }) => {
    const kind = classifyNavigation(url)
    // Google and Facebook sign-in open as popups; they share the feed's session, so the login sticks.
    if (kind === 'login') return { action: 'allow', overrideBrowserWindowOptions: { parent: win, width: 480, height: 640, autoHideMenuBar: true } }
    if (kind === 'pinterest') wc.loadURL(url)
    if (kind === 'external') openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', e => {
    const kind = classifyNavigation(e.url)
    if (kind === 'pinterest' || kind === 'login') return
    e.preventDefault()
    if (kind === 'external') openExternal(e.url)
  })
  wc.on('context-menu', (_e, params) => feedMenu(params).popup({ window: win }))
  const sendState = () => win.webContents.send('feed:state', { canGoBack: wc.navigationHistory.canGoBack() })
  wc.on('did-navigate', sendState)
  wc.on('did-navigate-in-page', sendState)
  wc.on('did-finish-load', () => events.emit('feed-loaded', wc.getURL()))
  win.contentView.addChildView(feed)
  wc.loadURL(FEED_HOME)
  return feed
}

function showFeed(on) {
  if (on) feedView().setVisible(true)
  else feed?.setVisible(false)
  layoutFeed()
}

const feedZoom = () => Math.min((win.getContentSize()[0] - 2 * (PAD + MAT)) / FEED_CSS_WIDTH, FEED_MAX_ZOOM)

function layoutFeed() {
  if (!feed || settings.mode !== 'feed') return
  const [w, h] = win.getContentSize()
  feed.setBounds({ x: PAD + MAT, y: PAD + FEED_BAR, width: w - 2 * (PAD + MAT), height: h - 2 * PAD - FEED_BAR - FEED_FOOT })
  feed.setBorderRadius(Math.max(radius() - MAT, 4))
  feed.webContents.setZoomFactor(feedZoom())
}

function saveFromFeed(params) {
  const pin = pinFromImage(params)
  savePin(pin).then(
    file => win.webContents.send('widget:saved', { id: pin.id, file }),
    err => win.webContents.send('widget:saved', { id: pin.id, error: err.message }),
  )
}

function feedMenu(params) {
  const history = feed.webContents.navigationHistory
  const items = []
  if (params.mediaType === 'image' && params.srcURL.startsWith('https://i.pinimg.com/')) {
    items.push({ label: 'Save image to Pictures', click: () => saveFromFeed(params) })
  }
  if (['pinterest', 'external'].includes(classifyNavigation(params.linkURL))) {
    items.push({ label: 'Open link in your browser', click: () => openExternal(params.linkURL) })
  }
  items.push({ label: 'Back', enabled: history.canGoBack(), click: () => history.goBack() }, { type: 'separator' }, ...menuItems())
  return Menu.buildFromTemplate(items)
}

// Auto-advance is Page Down on a timer, so Pinterest's own page scrolls and loads more as it would
// for you. It only runs on the home feed, only while the page is actually on screen, and not while
// your cursor is over the widget, since then you're reading or scrolling it yourself.
const SCROLL_PAGE = `document.visibilityState === 'visible' && location.pathname === '/'
  && (window.scrollBy({ top: innerHeight * 0.85, behavior: 'smooth' }), true)`
let feedTimer = null

function advanceFeed(cursor = screen.getCursorScreenPoint()) {
  const b = win.getBounds()
  const over = cursor.x >= b.x && cursor.x < b.x + b.width && cursor.y >= b.y && cursor.y < b.y + b.height
  if (!feed || over) return Promise.resolve(false)
  // A tick that lands mid-navigation has no page to run in; it's skipped like any other.
  return feed.webContents.executeJavaScript(SCROLL_PAGE).catch(() => false)
}

function scheduleFeedScroll() {
  clearInterval(feedTimer)
  if (settings.mode === 'feed' && settings.feedAuto && !gaming) feedTimer = setInterval(advanceFeed, settings.intervalSec * 1000)
}

// While a fullscreen game is in front the widget does no work at all: each flip costs up to most of
// a CPU core for a moment, which showed up as a hitch in games every 30 seconds.
let gaming = false
function setGaming(on) {
  gaming = on
  win.webContents.send('widget:gaming', on)
  scheduleFeedScroll()
  // The hidden home page is a whole Pinterest tab running its scripts; closing it is the only way to
  // stop them. It reopens when the frame next needs pins, and homeSeen stays so those don't repeat.
  if (on && home) onHome(() => { home?.destroy(); home = null; homeReady = null })
}

async function signOut() {
  await session.fromPartition(FEED_PARTITION).clearStorageData()
  feed?.webContents.loadURL(FEED_HOME)
  if (home) onHome(reloadHome)
}

// ---- your home feed, in the photo frame ----
// Pinterest's home page loads signed in, in a window that's never shown, and the frame reads the
// pins it lists: link, title, thumbnail. That page only scrolls when the frame is about to run out,
// a screenful at a time, so it moves through your feed at reading pace (about 25-40 new pins a
// screen; at 30 seconds a pin, a scroll every quarter hour). Pinterest keeps only ~80 pins in the
// page and drops the rest as it scrolls, so each screen is read as it goes and remembered by id.
//
// Offscreen rendering, because a plain hidden window stops running layout, and Pinterest's grid
// only loads more pins as its layout sees you near the bottom. It paints only while being read.
const HOME_VIEW = [1280, 1600] // a desktop-sized page: about 58 pins on screen when measured
const HOME_FPS = 10 // enough for the grid to lay out after a scroll; nobody watches these frames
const HOME_SETTLE_MS = 2000 // after a scroll; new pins had all arrived within 2.5s when measured
const HOME_SCROLLS = 4 // screens tried for one batch before handing back what there is
// Past this many screens the home feed reloads instead of scrolling on. Measured on a real account
// (2026-11-15): the first 17 screens were all on-taste, then unrelated trending pins (a singer's
// memes) took over from screen 18; and a reload shared only 1 of its first 113 pins with the load
// before, so reloading keeps the frame at the top of your feed without repeats. Search results
// are ranked for the query all the way down, so search scrolls on.
let homeReloadScreens = 8
// Runs in Pinterest's page, which renders well after its load event: wait for your signed-in
// header and the grid, or the signed-out header. Markers measured on a signed-in feed, 2026-10-30.
const readGrid = pathname => `new Promise(resolve => {
  const t0 = Date.now()
  const look = () => {
    const signedOut = document.querySelector('[data-test-id=unauth-header]') !== null
    const signedIn = !signedOut && location.pathname === ${JSON.stringify(pathname)} && document.querySelector('[data-test-id=header]') !== null
    const grid = document.querySelectorAll('[data-grid-item]')
    if (!signedOut && !(signedIn && grid.length) && Date.now() - t0 < 15000) return setTimeout(look, 500)
    resolve({ signedIn, items: [...grid].map(el => {
      const link = el.querySelector('a[href*="/pin/"]')
      return {
        href: link?.getAttribute('href') ?? '',
        label: link?.getAttribute('aria-label') ?? '',
        src: el.querySelector('img')?.src ?? '',
        ad: el.querySelector('[data-test-id^=pincard-oneTap]') !== null,
      }
    }) })
  }
  look()
})`

let home = null
let homeReady = null
let pinterestBase = 'https://www.pinterest.com' // the probe points this at a stand-in grid
const homeSeen = new Set()
let homeDepth = 0 // screens scrolled since the page loaded
let homeQueue = Promise.resolve()
// Reads, scrolls and reloads take turns, so a reload never lands in the middle of a read.
const onHome = job => (homeQueue = homeQueue.then(job, job))

function homePage() {
  if (!home) {
    home = new BrowserWindow({
      show: false, width: HOME_VIEW[0], height: HOME_VIEW[1],
      webPreferences: { partition: FEED_PARTITION, offscreen: true, backgroundThrottling: false },
    })
    const wc = home.webContents
    wc.setAudioMuted(true)
    wc.setFrameRate(HOME_FPS)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', e => classifyNavigation(e.url) === 'pinterest' || e.preventDefault())
  }
  const wc = home.webContents
  // A failed load (offline) closes the page, so the next read starts it over.
  if (!homeReady) {
    homeDepth = 0
    homeReady = home.loadURL(pageUrl()).catch(err => { closeHome(); throw err })
  }
  return homeReady.then(() => wc)
}

function reloadHome() {
  homeReady = null
  return homePage()
}

function closeHome() {
  home?.destroy()
  home = null
  homeReady = null
  homeSeen.clear()
}

function setSearch(query) {
  const search = query.trim()
  if (!search) throw new Error('A search needs at least one word')
  saveSettings({ search, searches: [search, ...settings.searches.filter(q => q.toLowerCase() !== search.toLowerCase())].slice(0, RECENT_SEARCHES) })
  // Already on a search: setMode has nothing to switch, so the old search's page closes here and the
  // frame starts over when the new settings arrive.
  if (settings.mode === 'frame' && settings.frame === 'search') {
    closeHome()
    win.webContents.send('widget:settings', rendererSettings())
  } else setMode('frame', 'search')
}

function openSearch() {
  win.show()
  if (settings.mode !== 'frame') setMode('frame')
  win.webContents.send('widget:search')
}

// The hidden page's address: your home feed, or the search the frame is showing.
const pageUrl = () => (settings.frame === 'search'
  ? `${pinterestBase}/search/pins/?q=${encodeURIComponent(settings.search)}`
  : `${pinterestBase}/`)

// The next pins you haven't been shown, scrolling the page on when the ones it lists are all seen.
async function morePins() {
  const wc = await homePage()
  const pathname = new URL(pageUrl()).pathname
  wc.startPainting()
  try {
    for (let tries = 0; tries < HOME_SCROLLS; tries++) {
      if (tries > 0 && settings.frame === 'home' && homeDepth >= homeReloadScreens) {
        await reloadHome()
      } else if (tries > 0) {
        await wc.executeJavaScript('scrollBy(0, innerHeight)')
        homeDepth++
        await new Promise(r => setTimeout(r, HOME_SETTLE_MS))
      }
      const page = await wc.executeJavaScript(readGrid(pathname))
      if (!page.signedIn) return { signedIn: false, pins: [] }
      const fresh = pinsFromGrid(page.items).filter(p => !homeSeen.has(p.id))
      fresh.forEach(p => homeSeen.add(p.id))
      if (fresh.length) return { signedIn: true, pins: fresh }
    }
    return { signedIn: true, pins: [] }
  } finally {
    // The page closes when you leave the home feed, which can happen mid-read.
    if (!wc.isDestroyed()) wc.stopPainting()
  }
}

// ---- curate ----

function setCurate(patch) {
  saveSettings(patch)
  win.webContents.send('widget:settings', rendererSettings())
}

// A pin as the widget page sends it: only its id, source and tags matter here.
const pinFrom = p => ({ id: String(p?.id ?? ''), source: String(p?.source ?? ''), tags: strings(p?.tags) })
let lastHidden = null // the last hidden pin, so unhiding it can give its tags back

// A pin hidden the moment it appears may not have its Pinterest tags yet, and then the hide would
// teach nothing. It's hidden at once and learned from when they arrive.
async function hidePin(raw) {
  const pin = pinFrom(raw)
  if (!PIN_ID.test(pin.id) || settings.hidden.includes(pin.id)) return
  setCurate({ hidden: [...settings.hidden, pin.id] })
  seeLessOnPinterest(pin.id).catch(err => console.log('see less failed', pin.id, err.message))
  const fetched = await tagsFor(pin.id).catch(() => [])
  const full = { ...pin, tags: [...new Set([...pin.tags, ...fetched])] }
  lastHidden = full
  setCurate({ taste: learn(settings.taste, full, -1) })
}

// Pinterest's own "See less" on the pin, sent through the signed-in feed session, so its home feed
// learns the same thing Pinframe did. Captured from the web app's pin menu; Pinterest has no public
// endpoint for it. Only Pinterest pins have all-digit ids.
async function seeLessOnPinterest(id) {
  if (!/^\d+$/.test(id) || probe) return
  const feed = session.fromPartition(FEED_PARTITION)
  const csrf = (await feed.cookies.get({ url: 'https://www.pinterest.com', name: 'csrftoken' }))[0]?.value
  if (!csrf) return // signed out: nothing to tell
  const data = { options: { url: `/v3/pfy/${id}/feedback/`, data: { pin: id, feedback_type: 4, source: 2 } }, context: {} }
  const res = await feed.fetch('https://www.pinterest.com/resource/ApiResource/update/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json',
      'X-CSRFToken': csrf,
      'X-Requested-With': 'XMLHttpRequest',
      'X-Pinterest-PWS-Handler': 'www/index.js',
      Origin: 'https://www.pinterest.com',
      Referer: 'https://www.pinterest.com/',
    },
    body: `source_url=${encodeURIComponent('/')}&data=${encodeURIComponent(JSON.stringify(data))}`,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

function unhideLast() {
  const id = settings.hidden.at(-1)
  const taste = lastHidden?.id === id ? learn(settings.taste, lastHidden, 1) : settings.taste
  lastHidden = null
  setCurate({ hidden: settings.hidden.slice(0, -1), taste })
}

function muteTag(tag) {
  if (settings.mutedWords.some(w => w.toLowerCase() === tag.toLowerCase())) return
  setCurate({ mutedWords: [...settings.mutedWords, tag] })
}

function setLayout(layout, gridMix = settings.gridMix) {
  saveSettings({ layout, gridMix })
  resizeTo(anchored(win.getBounds(), windowSize()))
  win.webContents.send('widget:settings', rendererSettings())
}

function curateMenu() {
  const n = settings.hidden.length
  const learned = Object.keys(settings.taste).length
  return {
    label: 'Curate',
    submenu: [
      { label: 'Skip memes and text posts', type: 'checkbox', checked: settings.skipMemes, click: item => setCurate({ skipMemes: item.checked }) },
      { label: "Skip pins you've saved", type: 'checkbox', checked: settings.skipSaved, click: item => setCurate({ skipSaved: item.checked }) },
      { type: 'separator' },
      ...SHAPES.map(shape => ({ label: SHAPE_NAMES[shape], type: 'radio', checked: settings.shape === shape, click: () => setCurate({ shape }) })),
      { type: 'separator' },
      {
        label: settings.mutedWords.length ? `Muted words (${settings.mutedWords.length})…` : 'Muted words…',
        click: () => { win.show(); if (settings.mode !== 'frame') setMode('frame'); win.webContents.send('widget:mute') },
      },
      { label: 'Unhide the last hidden pin', enabled: n > 0, click: unhideLast },
      { label: n ? `Unhide all ${n} hidden pins` : 'No hidden pins', enabled: n > 0, click: () => setCurate({ hidden: [] }) },
      {
        label: learned ? `Forget what hiding learned (${learned} tags)` : 'Nothing learned from hiding yet',
        enabled: learned > 0, click: () => setCurate({ taste: {} }),
      },
    ],
  }
}

// ---- menus and tray ----

const loginItem = () => ({ path: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] })

// pin is the one under the pointer when the menu opened on the frame: it adds Hide and Mute.
function menuItems(pin = null) {
  const tags = pin ? [...new Set(pin.tags)] : []
  return [
    ...(pin ? [
      { label: 'Hide this pin', click: () => hidePin(pin) },
      ...(tags.length ? [{ label: 'Mute', submenu: tags.map(t => ({ label: t.replace(/&/g, '&&'), click: () => muteTag(t) })) }] : []),
      { type: 'separator' },
    ] : []),
    { label: 'Your home feed', type: 'radio', checked: settings.mode === 'frame' && settings.frame === 'home', click: () => setMode('frame', 'home') },
    {
      label: settings.search ? `Search: ${settings.search}` : 'Search…', type: 'radio', checked: settings.mode === 'frame' && settings.frame === 'search',
      click: () => (settings.search ? setMode('frame', 'search') : openSearch()),
    },
    { label: 'Boards', type: 'radio', checked: settings.mode === 'frame' && settings.frame === 'boards', click: () => setMode('frame', 'boards') },
    { label: 'Live feed', type: 'radio', checked: settings.mode === 'feed', click: () => setMode('feed') },
    { type: 'separator' },
    { label: 'New search…', click: openSearch },
    ...(settings.searches.length > 1
      ? [{ label: 'Recent searches', submenu: settings.searches.filter(q => q !== settings.search).map(q => ({ label: q, click: () => setSearch(q) })) }]
      : []),
    { label: 'Edit boards…', click: () => { win.show(); setMode('frame', 'boards'); win.webContents.send('widget:edit') } },
    curateMenu(),
    {
      label: 'Layout',
      submenu: [
        { label: 'One at a time', type: 'radio', checked: settings.layout === 'single', click: () => setLayout('single') },
        { label: 'Four at a time, mixed', type: 'radio', checked: settings.layout === 'grid' && settings.gridMix === 'mixed', click: () => setLayout('grid', 'mixed') },
        {
          label: 'Four at a time, one source each', type: 'radio', checked: settings.layout === 'grid' && settings.gridMix === 'sources',
          click: () => setLayout('grid', 'sources'),
        },
      ],
    },
    {
      label: 'Size',
      submenu: Object.keys(SIZES).map(size => ({
        label: SIZE_NAMES[size], type: 'radio', checked: settings.size === size, click: () => setSize(size),
      })),
    },
    {
      label: 'Change every',
      submenu: INTERVALS.map(([sec, label]) => ({
        label, type: 'radio', checked: settings.intervalSec === sec,
        click: () => {
          saveSettings({ intervalSec: sec })
          scheduleFeedScroll()
          win.webContents.send('widget:settings', rendererSettings())
        },
      })),
    },
    { type: 'separator' },
    { label: 'Keep on top', type: 'checkbox', checked: settings.onTop, click: item => { win.setAlwaysOnTop(item.checked); saveSettings({ onTop: item.checked }) } },
    {
      label: 'Start with Windows', type: 'checkbox', checked: app.getLoginItemSettings(loginItem()).openAtLogin,
      click: item => app.setLoginItemSettings({ ...loginItem(), openAtLogin: item.checked }),
    },
    { label: 'Open saved pins folder', click: () => { fs.mkdirSync(saveDir(), { recursive: true }); shell.openPath(saveDir()) } },
    { label: 'Sign out of Pinterest', click: signOut },
    { type: 'separator' },
    { label: 'Quit Pinframe', role: 'quit' },
  ]
}

const menu = pin => Menu.buildFromTemplate(menuItems(pin))

// 32px at scale 2 stays crisp in the tray at 125-200% display scaling.
const trayIcon = () => nativeImage.createFromBuffer(iconPixels(32), { width: 32, height: 32, scaleFactor: 2 })

function bringBack() {
  win.show()
  win.moveTop()
}

// ---- pins ----

function savedFiles() {
  const dir = saveDir()
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).flatMap(name => {
    const id = idFromSavedName(name)
    return id ? [{ id, file: path.join(dir, name) }] : []
  })
}

async function savePin(pin) {
  if (!PIN_ID.test(pin.id)) throw new Error(`Not a pin id: ${pin.id}`)
  for (const url of saveCandidates(pin.image)) {
    const res = await net.fetch(url)
    if (!res.ok) continue
    const ext = IMAGE_TYPES[res.headers.get('content-type')?.split(';')[0]] ?? path.extname(new URL(url).pathname).slice(1)
    fs.mkdirSync(saveDir(), { recursive: true })
    const file = path.join(saveDir(), savedName(pin, ext))
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()))
    return file
  }
  throw new Error(`Pinterest refused every copy of pin ${pin.id}`)
}

// Reddit answers 429 to anything quicker than about one request every few seconds, so its feeds
// are fetched one at a time with a gap, kept on disk, and reused while fresh. Boards refresh twice
// an hour, so a fresh copy is one a little younger than that.
const SITE_NAMES = { pinterest: 'Pinterest', reddit: 'Reddit', deviantart: 'DeviantArt', tumblr: 'Tumblr', bluesky: 'Bluesky' }
const REDDIT_GAP_MS = 4000
const FEED_FRESH_MS = 25 * 60 * 1000
const FEED_AGENT = 'pinframe/0.2 (personal desktop photo-frame widget)'
let redditTurn = Promise.resolve()
let redditLast = 0

// Probes wipe their profile every run, so their feed copies live beside it instead: back-to-back
// probe runs would otherwise ask Reddit for the same subreddit each time and get turned away.
const feedCacheDir = () => (probe ? path.join(app.getPath('temp'), 'pinframe-probe-feeds') : path.join(app.getPath('userData'), 'feeds'))
const feedCacheFile = feed => path.join(feedCacheDir(), `${Buffer.from(feed.url ?? `${feed.actor}/${feed.rkey}`).toString('base64url').slice(-120)}.xml`)

function cachedFeed(feed) {
  try {
    const file = feedCacheFile(feed)
    return { xml: fs.readFileSync(file, 'utf8'), age: Date.now() - fs.statSync(file).mtimeMs }
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

// Bluesky feed links name the feed's maker by handle; its API wants their DID.
const bskyDids = new Map()
async function resolveBluesky(feed) {
  if (feed.url) return feed
  if (!bskyDids.has(feed.actor)) {
    const res = await net.fetch(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(feed.actor)}`)
    if (!res.ok) throw new Error(`${feed.label}: Bluesky has no account ${feed.actor}`)
    bskyDids.set(feed.actor, (await res.json()).did)
  }
  return { ...feed, url: blueskyFeedUrl(bskyDids.get(feed.actor), feed.rkey) }
}

async function fetchFeed(unresolved) {
  const feed = await resolveBluesky(unresolved)
  const site = SITE_NAMES[feed.kind]
  const res = await net.fetch(feed.url, { headers: { 'User-Agent': FEED_AGENT } })
    .catch(err => { throw new Error(`${feed.label}: couldn't reach ${site} (${err.message})`) })
  if (res.status === 404) throw new Error(`${feed.label}: ${site} has nothing public by that name`)
  if (res.status === 429) throw new Error(`${feed.label}: ${site} asked Pinframe to slow down; it tries again on the next refresh`)
  if (!res.ok) throw new Error(`${feed.label}: ${site} answered ${res.status}`)
  const xml = await res.text()
  fs.mkdirSync(path.dirname(feedCacheFile(feed)), { recursive: true })
  fs.writeFileSync(feedCacheFile(feed), xml)
  return xml
}

function fetchReddit(feed) {
  const turn = redditTurn.then(async () => {
    const wait = redditLast + REDDIT_GAP_MS - Date.now()
    if (wait > 0) await new Promise(r => setTimeout(r, wait))
    try {
      return await fetchFeed(feed)
    } finally {
      redditLast = Date.now()
    }
  })
  redditTurn = turn.catch(() => {})
  return turn
}

async function loadFeed(source) {
  const feed = toFeed(source)
  const cached = feed.kind === 'reddit' ? cachedFeed(feed) : null
  if (cached && cached.age < FEED_FRESH_MS) return parseSource(feed, cached.xml)
  try {
    return parseSource(feed, await (feed.kind === 'reddit' ? fetchReddit(feed) : fetchFeed(feed)))
  } catch (err) {
    // A stale copy beats an empty cell while Reddit cools off.
    if (cached) return parseSource(feed, cached.xml)
    throw err
  }
}

// Pinterest's own tags for a pin: the visual_annotation list its image model gives every pin, the
// same words as the "ideas" links under a pin on the site. Only numeric pin ids answer (home feed
// and profile pins); board feeds' opaque ids don't. Asked one at a time, a second apart, and kept.
const TAG_GAP_MS = 1000
const pinTags = new Map()
let tagTurn = Promise.resolve()
const tagsFile = () => path.join(app.getPath('userData'), 'tags.json')

function loadTags() {
  try {
    for (const [id, tags] of Object.entries(JSON.parse(fs.readFileSync(tagsFile(), 'utf8')))) pinTags.set(id, tags)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

let tagsSaveTimer = null
function saveTagsSoon() {
  clearTimeout(tagsSaveTimer)
  tagsSaveTimer = setTimeout(() => fs.writeFileSync(tagsFile(), JSON.stringify(Object.fromEntries(pinTags))), 5000)
}

function tagsFor(id) {
  if (!/^\d+$/.test(id)) return Promise.resolve([])
  if (pinTags.has(id)) return Promise.resolve(pinTags.get(id))
  const turn = tagTurn.then(async () => {
    if (pinTags.has(id)) return pinTags.get(id)
    const data = encodeURIComponent(JSON.stringify({ options: { id, field_set_key: 'detailed' } }))
    const res = await net.fetch(`https://www.pinterest.com/resource/PinResource/get/?data=${data}`, {
      headers: { Accept: 'application/json', 'X-Pinterest-PWS-Handler': 'www/pin/[id].js' },
    })
    await new Promise(r => setTimeout(r, TAG_GAP_MS))
    if (!res.ok) return []
    const pin = (await res.json()).resource_response?.data
    // Pinterest has no picture tags for about a quarter of pins (often fresh uploads); the uploader's
    // own hashtags in the description fill in.
    const hashtags = [...String(pin?.description ?? '').matchAll(/#([\p{L}\p{N}_]{2,40})/gu)].map(m => `#${m[1].toLowerCase()}`)
    const tags = [...(pin?.pin_join?.visual_annotation ?? []).filter(t => typeof t === 'string').slice(0, 8), ...new Set(hashtags)].slice(0, 14)
    pinTags.set(id, tags)
    saveTagsSoon()
    return tags
  })
  tagTurn = turn.catch(() => {})
  return turn
}

ipcMain.handle('settings:get', () => rendererSettings())

ipcMain.handle('settings:sources', (_e, lines) => {
  lines.forEach(toFeed)
  saveSettings({ sources: lines })
  return rendererSettings()
})

ipcMain.handle('pin:tags', (_e, id) => tagsFor(id))

ipcMain.handle('feeds:load', async (_e, sources) => {
  const results = await Promise.allSettled(sources.map(loadFeed))
  const seen = new Set()
  const pins = results.flatMap(r => (r.status === 'fulfilled' ? r.value : [])).filter(p => !seen.has(p.id) && seen.add(p.id))
  const problems = results.flatMap(r => (r.status === 'rejected' ? [r.reason.message] : []))
  return { pins, problems }
})

ipcMain.handle('pin:saved-ids', () => savedFiles().map(f => f.id))
// A save teaches the opposite of a hide: more like this.
ipcMain.handle('pin:save', async (_e, pin) => {
  const file = await savePin(pin)
  setCurate({ taste: learn(settings.taste, pinFrom(pin), 1) })
  return file
})

ipcMain.handle('pin:gif', async (_e, image) => {
  // Only Pinterest keeps an animated original beside the still.
  if (new URL(image).hostname !== 'i.pinimg.com') return null
  if (!gifs.has(image)) {
    const res = await net.fetch(gifOriginal(image), { method: 'HEAD' })
    gifs.set(image, res.ok ? gifOriginal(image) : null)
  }
  return gifs.get(image)
})

ipcMain.handle('pin:reveal', (_e, id) => {
  const saved = savedFiles().find(f => f.id === id)
  if (saved) shell.showItemInFolder(saved.file)
})

ipcMain.handle('pin:open', (_e, link) => {
  const ok = /^https:\/\/www\.pinterest\.com\/pin\/[A-Za-z0-9_-]+\/?$/.test(link)
    || /^https:\/\/www\.reddit\.com\/r\/\w+\/comments\//.test(link)
    || /^https:\/\/www\.deviantart\.com\/[\w-]+\/art\//.test(link)
    || /^https:\/\/[a-z0-9-]+\.tumblr\.com\/post\/\d+/.test(link)
    || /^https:\/\/bsky\.app\/profile\/[^/]+\/post\/[a-z0-9]+$/.test(link)
  if (!ok) throw new Error(`Not a pin, post or deviation link: ${link}`)
  return openExternal(link)
})

ipcMain.handle('home:more', () => onHome(morePins))
ipcMain.on('home:reload', () => { if (home) onHome(reloadHome) })
ipcMain.on('search:set', (_e, query) => { if (typeof query === 'string' && query.trim()) setSearch(query) })

ipcMain.on('widget:fit', (_e, r) => {
  ratio = r
  if (!dragFrom && settings.mode === 'frame') resizeTo(anchored(win.getBounds(), windowSize()))
})

ipcMain.on('widget:mode', (_e, mode) => setMode(mode === 'feed' ? 'feed' : 'frame'))
ipcMain.on('feed:back', () => feed?.webContents.navigationHistory.goBack())
ipcMain.on('feed:home', () => feed?.webContents.loadURL(FEED_HOME))
ipcMain.on('feed:auto', (_e, on) => {
  saveSettings({ feedAuto: on === true })
  scheduleFeedScroll()
  win.webContents.send('widget:settings', rendererSettings())
})

let dragFrom = null
ipcMain.on('drag:start', () => {
  clearInterval(resizeTimer)
  dragFrom = win.getBounds()
})
// setBounds with the size pinned rather than setPosition: at fractional display scaling, repeated
// setPosition calls on a frameless window can grow it a pixel at a time.
ipcMain.on('drag:move', (_e, dx, dy) => {
  if (dragFrom) win.setBounds({ ...dragFrom, x: dragFrom.x + Math.round(dx), y: dragFrom.y + Math.round(dy) })
})
ipcMain.on('drag:end', () => {
  if (!dragFrom) return
  dragFrom = null
  const { x, y } = win.getBounds()
  saveSettings({ x, y })
})

// The grip resizes the live feed from its bottom-right corner, so the top-left stays put. A
// transparent window can't use Windows' own resize borders, hence this by hand.
let resizeFrom = null
ipcMain.on('resize:start', () => {
  clearInterval(resizeTimer)
  resizeFrom = win.getBounds()
})
ipcMain.on('resize:move', (_e, dx, dy) => {
  if (!resizeFrom) return
  const a = screen.getDisplayMatching(resizeFrom).workArea
  const width = Math.min(Math.max(resizeFrom.width + Math.round(dx), FEED_MIN[0] + PAD * 2), a.x + a.width + PAD - resizeFrom.x)
  const height = Math.min(Math.max(resizeFrom.height + Math.round(dy), FEED_MIN[1] + PAD * 2), a.y + a.height + PAD - resizeFrom.y)
  win.setBounds({ x: resizeFrom.x, y: resizeFrom.y, width, height })
})
ipcMain.on('resize:end', () => {
  if (!resizeFrom) return
  resizeFrom = null
  const { width, height } = win.getBounds()
  saveSettings({ feedBox: [width - PAD * 2, height - PAD * 2] })
})

ipcMain.on('menu:show', (_e, pin) => menu(pin ? pinFrom(pin) : null).popup({ window: win }))
ipcMain.on('pin:hide', (_e, pin) => hidePin(pin))
ipcMain.on('pin:mute', (_e, tag) => { if (typeof tag === 'string' && tag.trim()) muteTag(tag.trim()) })
ipcMain.handle('curate:muted', (_e, words) => {
  setCurate({ mutedWords: strings(words).map(w => w.trim()).filter(Boolean) })
  return rendererSettings()
})
ipcMain.on('widget:shown', (_e, state) => events.emit('shown', state))

function start() {
  settings = loadSettings()
  loadTags()
  if (probe) saveSettings({ sources: (flag('source') ?? 'pinterest').split(','), mode: flag('mode') === 'feed' ? 'feed' : 'frame' })

  const size = windowSize()
  win = new BrowserWindow({
    ...startPosition(size),
    width: size.width,
    height: size.height,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: settings.onTop,
    show: false,
    title: 'Pinframe',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  })
  // A link or file dropped on the widget would otherwise replace the widget page.
  win.webContents.on('will-navigate', e => e.preventDefault())
  if (!app.isPackaged) win.webContents.on('console-message', e => console.log('[renderer]', e.message))
  win.on('resize', layoutFeed)
  win.once('ready-to-show', () => (probe ? win.showInactive() : win.show()))
  win.loadFile('index.html')
  if (settings.mode === 'feed') showFeed(true)
  scheduleFeedScroll()

  if (probe) {
    require('./probe')({
      app, win, mode: probe, flag, events, setSize, setMode, setCurate, setLayout, advanceFeed, feedView: () => feed,
      homeView: () => home, setPinterestBase: url => { pinterestBase = url }, setSearch,
      setHomeReloadScreens: n => { homeReloadScreens = n }, setGaming,
    })
    return
  }
  watchGames(() => new Set(app.getAppMetrics().map(m => m.pid)), setGaming)
  tray = new Tray(trayIcon())
  tray.setToolTip('Pinframe')
  tray.on('click', bringBack)
  tray.on('right-click', () => tray.popUpContextMenu(menu()))
}

if (!probe && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', bringBack)
  app.whenReady().then(start)
}
