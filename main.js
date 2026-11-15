const { app, BrowserWindow, WebContentsView, ipcMain, Menu, Tray, nativeImage, net, screen, session, shell } = require('electron')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { PIN_ID, toFeed, parseFeed, saveCandidates, gifOriginal, savedName, idFromSavedName } = require('./feed')
const { classifyNavigation, pinFromImage, pinsFromGrid } = require('./live')
const { iconPixels } = require('./icon')
const { SHAPES } = require('./curate')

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
// skipSaved leaves out pins already in your saved folder; shape is 'any', 'portrait' or 'landscape'.
const DEFAULTS = {
  mode: 'frame', frame: 'boards', sources: [], search: '', searches: [], size: 'medium', feedBox: null, feedAuto: false, intervalSec: 30, onTop: false, x: null, y: null,
  hidden: [], mutedWords: [], skipSaved: false, shape: 'any',
}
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
    shape: SHAPES.includes(stored.shape) ? stored.shape : DEFAULTS.shape,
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
  shape: settings.shape,
  radius: radius(),
  dev: !app.isPackaged,
})

function windowFor(size, r) {
  const [w, h] = SIZES[size]
  const clamped = Math.min(Math.max(r, RATIO_RANGE[0]), RATIO_RANGE[1])
  return { width: Math.round(Math.sqrt((w * h) / clamped)) + PAD * 2, height: Math.round(Math.sqrt(w * h * clamped)) + PAD * 2 }
}

function windowSize() {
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
  if (settings.mode === 'feed' && settings.feedAuto) feedTimer = setInterval(advanceFeed, settings.intervalSec * 1000)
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

function hidePin(id) {
  if (!PIN_ID.test(id) || settings.hidden.includes(id)) return
  setCurate({ hidden: [...settings.hidden, id] })
}

function curateMenu() {
  const n = settings.hidden.length
  return {
    label: 'Curate',
    submenu: [
      { label: "Skip pins you've saved", type: 'checkbox', checked: settings.skipSaved, click: item => setCurate({ skipSaved: item.checked }) },
      { type: 'separator' },
      ...SHAPES.map(shape => ({ label: SHAPE_NAMES[shape], type: 'radio', checked: settings.shape === shape, click: () => setCurate({ shape }) })),
      { type: 'separator' },
      {
        label: settings.mutedWords.length ? `Muted words (${settings.mutedWords.length})…` : 'Muted words…',
        click: () => { win.show(); if (settings.mode !== 'frame') setMode('frame'); win.webContents.send('widget:mute') },
      },
      { label: 'Unhide the last hidden pin', enabled: n > 0, click: () => setCurate({ hidden: settings.hidden.slice(0, -1) }) },
      { label: n ? `Unhide all ${n} hidden pins` : 'No hidden pins', enabled: n > 0, click: () => setCurate({ hidden: [] }) },
    ],
  }
}

// ---- menus and tray ----

const loginItem = () => ({ path: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] })

// pinId is the pin on the frame when the menu opened from it, which adds Hide this pin.
function menuItems(pinId = null) {
  return [
    ...(pinId ? [{ label: 'Hide this pin', click: () => hidePin(pinId) }, { type: 'separator' }] : []),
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

const menu = pinId => Menu.buildFromTemplate(menuItems(pinId))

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

async function loadFeed(source) {
  const feed = toFeed(source)
  const res = await net.fetch(feed.url).catch(err => { throw new Error(`${feed.label}: couldn't reach Pinterest (${err.message})`) })
  if (res.status === 404) throw new Error(`${feed.label}: no public board or profile by that name`)
  if (!res.ok) throw new Error(`${feed.label}: Pinterest answered ${res.status}`)
  return parseFeed(await res.text())
}

ipcMain.handle('settings:get', () => rendererSettings())

ipcMain.handle('settings:sources', (_e, lines) => {
  lines.forEach(toFeed)
  saveSettings({ sources: lines })
  return rendererSettings()
})

ipcMain.handle('feeds:load', async (_e, sources) => {
  const results = await Promise.allSettled(sources.map(loadFeed))
  const seen = new Set()
  const pins = results.flatMap(r => (r.status === 'fulfilled' ? r.value : [])).filter(p => !seen.has(p.id) && seen.add(p.id))
  const problems = results.flatMap(r => (r.status === 'rejected' ? [r.reason.message] : []))
  return { pins, problems }
})

ipcMain.handle('pin:saved-ids', () => savedFiles().map(f => f.id))
ipcMain.handle('pin:save', (_e, pin) => savePin(pin))

ipcMain.handle('pin:gif', async (_e, image) => {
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
  if (!/^https:\/\/www\.pinterest\.com\/pin\/[A-Za-z0-9_-]+\/?$/.test(link)) throw new Error(`Not a pin link: ${link}`)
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

ipcMain.on('menu:show', (_e, pinId) => menu(typeof pinId === 'string' ? pinId : null).popup({ window: win }))
ipcMain.on('pin:hide', (_e, id) => hidePin(id))
ipcMain.handle('curate:muted', (_e, words) => {
  setCurate({ mutedWords: strings(words).map(w => w.trim()).filter(Boolean) })
  return rendererSettings()
})
ipcMain.on('widget:shown', (_e, state) => events.emit('shown', state))

function start() {
  settings = loadSettings()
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
      app, win, mode: probe, flag, events, setSize, setMode, setCurate, advanceFeed, feedView: () => feed,
      homeView: () => home, setPinterestBase: url => { pinterestBase = url }, setSearch,
      setHomeReloadScreens: n => { homeReloadScreens = n },
    })
    return
  }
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
