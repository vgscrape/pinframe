// `npm run smoke` and `npm run snap`: run the real widget against a live board and check it end to end.
//   smoke  waits for a pin, saves, flips, curates (hide, mute, shape), loads Reddit and DeviantArt,
//          learns from a hide, shows four at a time, drags, opens the live feed and comes back, resizes, shows
//          the home feed and a search in the frame, prints a JSON report, exits 1 on any failed check
//   snap   writes a PNG (--out=, plus --hover to show controls, --edit, --mute or --search for a back face,
//          --size=small|medium|large|xlarge, --mode=feed for the live feed)
const { desktopCapturer, screen } = require('electron')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { parseFeed } = require('./feed')

module.exports = async function runProbe({ app, win, mode, flag, events, setSize, setMode, setCurate, setLayout, advanceFeed, feedView, homeView, setPinterestBase, setSearch, setHomeReloadScreens, setGaming }) {
  const next = name => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`no ${name} within 30s`)), 30_000)
    events.once(name, value => { clearTimeout(timeout); resolve(value) })
  })
  const js = code => win.webContents.executeJavaScript(code)
  const wait = ms => new Promise(r => setTimeout(r, ms))
  const until = async (label, read, ok, ms = 30_000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await wait(250)) {
      const value = await read()
      if (ok(value)) return value
    }
    throw new Error(`no ${label} within ${ms / 1000}s`)
  }
  // A page capture leaves out the feed's native view (and capturing that view alone fails), so the
  // feed is captured as the composited window, the way Windows draws it.
  const capture = async () => {
    if (!feedView()?.getVisible()) return win.webContents.capturePage()
    const { width, height } = win.getBounds()
    const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: width * scale, height: height * scale } })
    const source = sources.find(s => s.id === win.getMediaSourceId())
    if (!source) throw new Error('the widget window is not among the capturable windows')
    return source.thumbnail
  }
  const feedMode = flag('mode') === 'feed'
  const firstShown = next(feedMode ? 'feed-loaded' : 'shown')

  try {
    if (mode === 'snap') {
      if (flag('size')) setSize(flag('size'))
      await firstShown
      // --layout=grid or --layout=sources shows four at a time, mixed or one source per square.
      if (flag('layout')) {
        setLayout('grid', flag('layout') === 'sources' ? 'sources' : 'mixed')
        await until('four squares', () => js('window.dbg.state().cells'), c => c.length === 4 && c.every(Boolean), 60_000)
      }
      if (process.argv.includes('--hover')) await js('window.dbg.hover(true)')
      if (process.argv.includes('--edit')) await js('window.dbg.edit()')
      if (process.argv.includes('--mute')) await js('window.dbg.editMuted()')
      if (process.argv.includes('--search')) await js('window.dbg.editSearch()')
      if (process.argv.includes('--then-feed')) {
        const loaded = next('feed-loaded')
        setMode('feed')
        await loaded
      }
      // --feed-box=WxH resizes the feed tile as the grip would.
      if (flag('feed-box')) {
        const [w, h] = flag('feed-box').split('x').map(Number)
        win.setBounds({ ...win.getBounds(), width: w + 28, height: h + 28 })
      }
      // A public board shows the same pin grid as a signed-in home feed, so it stands in for one.
      if (flag('feed-url')) {
        const loaded = next('feed-loaded')
        feedView().webContents.loadURL(flag('feed-url'))
        await loaded
      }
      // Past the 700ms crossfade and the 450ms flip; the feed page keeps drawing after its load event.
      await wait(feedView()?.getVisible() ? 2500 : 900)
      if (feedView()) {
        console.log('[diag] view', JSON.stringify({ visible: feedView().getVisible(), bounds: feedView().getBounds(), winVisible: win.isVisible(), widgetPage: await js('document.visibilityState') }))
        console.log('[diag] page', await feedView().webContents.executeJavaScript(
          'JSON.stringify({ url: location.href, visibility: document.visibilityState, text: document.body.innerText.length, cssWidth: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth })'))
        if (process.argv.includes('--measure-grid')) {
          const wc = feedView().webContents
          const viewWidth = feedView().getBounds().width
          for (const cssWidth of [540, 400, 320, 280, 260]) {
            wc.setZoomFactor(viewWidth / cssWidth)
            await wait(1500)
            console.log('[diag] grid', cssWidth, await wc.executeJavaScript(`(() => {
              const links = [...document.querySelectorAll('a[href*="/pin/"]')].filter(a => a.querySelector('img'))
              const items = [...new Set(links.map(a => a.closest('[data-grid-item]') ?? a))]
              const rects = items.map(el => el.getBoundingClientRect()).filter(r => r.width > 0)
              const fixed = [...document.querySelectorAll('body *')].filter(el => {
                const s = getComputedStyle(el); const r = el.getBoundingClientRect()
                return (s.position === 'fixed' || s.position === 'sticky') && r.top <= 1 && r.height > 20 && r.height < 160 && r.width > innerWidth * 0.6
              }).map(el => el.tagName + (el.dataset.testId ? '[data-test-id=' + el.dataset.testId + ']' : '') + ' h' + Math.round(el.getBoundingClientRect().height))
              return JSON.stringify({ innerWidth, scrollWidth: document.documentElement.scrollWidth, pins: rects.length, gridItems: items.filter(el => el.hasAttribute('data-grid-item')).length,
                columns: [...new Set(rects.map(r => Math.round(r.left)))].sort((a, b) => a - b), widths: [...new Set(rects.map(r => Math.round(r.width)))], fixedTop: fixed.slice(0, 4) })
            })()`))
          }
        }
        // The sign-in QR code is the largest square image on the login prompt.
        const qr = await feedView().webContents.executeJavaScript(`Math.max(0, ...[...document.querySelectorAll('img, canvas, svg')]
          .map(el => el.getBoundingClientRect()).filter(r => r.width >= 60 && Math.abs(r.width - r.height) < 2).map(r => r.width))`)
        console.log('[diag] qr', JSON.stringify({ css: Math.round(qr), onScreen: Math.round(qr * feedView().webContents.getZoomFactor()) }))
      }
      const out = path.resolve(flag('out') ?? 'snaps/widget.png')
      fs.mkdirSync(path.dirname(out), { recursive: true })
      let image = await capture()
      // --crop=x,y,w,h (window px) enlarges one region 4x, for checking small details like the grip.
      if (flag('crop')) {
        const [x, y, width, height] = flag('crop').split(',').map(Number)
        const scale = image.getSize().width / win.getBounds().width
        image = image.crop({ x: x * scale, y: y * scale, width: width * scale, height: height * scale }).resize({ width: width * 4, quality: 'best' })
      }
      fs.writeFileSync(out, image.toPNG())
      console.log(out)
      return app.exit(0)
    }

    const resized = 400 // past main.js's 240ms resize
    const tileRatio = () => { const b = win.getBounds(); return (b.height - 28) / (b.width - 28) }
    const tileArea = () => { const b = win.getBounds(); return (b.width - 28) * (b.height - 28) }
    const clampRatio = r => Math.min(Math.max(r, 0.5), 2.2)

    const first = await firstShown
    await wait(resized)
    const before = await js('window.dbg.state()')
    const fitted = { pin: clampRatio(before.ratio), tile: tileRatio() }
    const saved = await js('window.dbg.save()')
    const after = await js('window.dbg.state()')
    const flipped = next('shown')
    await js('window.dbg.next()')
    const second = await flipped
    await wait(resized)

    // Curate. Hide by clicking the hover button with real input: top-left, radius * 0.45 in from the
    // tile's corner (medium: 26px radius), plus half the 26px button, plus the 14px pad.
    const at = 14 + Math.round(26 * 0.45) + 13
    const click = (x, y) => {
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, x, y })
    }
    await js('window.dbg.hover(true)')
    const hideTarget = await js('window.dbg.state().current.id')
    const hidMovedOn = next('shown')
    click(at, at)
    const afterHide = await hidMovedOn
    await js('window.dbg.hover(false)')
    const hid = { target: hideTarget, nowShowing: afterHide.id, ...(await js('({ hidden: window.dbg.state().curate.hidden, kept: window.dbg.kept(), pins: window.dbg.state().pins })')) }
    // Mute the longest title in the deck (many board pins are untitled): it leaves the kept count.
    const title = (await js('window.dbg.titles()')).sort((a, b) => b.length - a.length)[0]
    setCurate({ mutedWords: [title] })
    await wait(resized)
    const muted = { title, kept: await js('window.dbg.kept()') }
    // Landscape only: whatever shows next is landscape or square, or Curate says there's nothing.
    setCurate({ mutedWords: [], hidden: [], shape: 'landscape' })
    const flippedShape = next('shown')
    await js('window.dbg.next()')
    const shaped = await Promise.race([flippedShape.then(() => 'shown'), until('curate status', () => js('window.dbg.state().status'), s => s?.startsWith('Curate'), 60_000).then(() => 'status', () => 'neither')])
    const shapedState = await js('window.dbg.state()')
    setCurate({ shape: 'any' })
    await wait(resized)
    const curated = {
      hid,
      muted,
      shape: { outcome: shaped, ratio: shapedState.ratio, status: shapedState.status },
      reset: await js('({ kept: window.dbg.kept(), pins: window.dbg.state().pins })'),
    }
    if (!(await js('window.dbg.state().current'))) await js('window.dbg.next()')

    // More sources: a Tumblr blog, a Bluesky feed, a subreddit and a DeviantArt search beside the
    // board, read live. The page has to be able to draw their images too, which its content policy
    // decides; the first four sources get a square each below, so those four are checked on screen.
    const bskyFeed = 'https://bsky.app/profile/did:plc:y7crv2yh74s7qhmtx3mvbgv5/feed/art-new'
    const mixedSources = ['pinterest/home-decor', 'tumblr: staff', bskyFeed, 'r/ImaginaryLandscapes', 'da: concept art']
    const sourced = await js(`window.dbg.useSources(${JSON.stringify(mixedSources)})`)
    // Four at a time, one source per square: five sources, so the first four get a square.
    setLayout('grid', 'sources')
    const gridCells = await until('four squares', () => js('window.dbg.state().cells'), c => c.length === 4 && c.every(Boolean), 60_000)
    await wait(resized)
    const gridState = { cells: gridCells, decoded: await js('window.dbg.decoded()'), window: win.getBounds(), decks: (await js('window.dbg.state()')).decks }
    // Hiding a square's picture moves that square on and teaches its tags.
    const gridTarget = gridCells[1].id
    await js('window.dbg.focus(1)')
    await js('window.dbg.hide()')
    const gridHid = await until('square 1 to move on', () => js('window.dbg.state().cells[1]'), c => c && c.id !== gridTarget, 30_000)
    setLayout('single')
    await until('the single frame back', () => js('window.dbg.state()'), s => s.layout === 'single' && s.current, 30_000)
    await wait(resized)
    const singleAgain = { tile: tileRatio(), pin: clampRatio((await js('window.dbg.state()')).ratio) }
    // Pinterest's picture tags for a numeric pin, and what a hide with tags teaches.
    const pinterestTags = await js(`window.api.tagsFor('424605071146230977')`)
    setCurate({ taste: {} })
    await js(`window.api.hidePin({ id: '9990001', source: 'probe', tags: ['probe', 'Hair Towel Aesthetic'] })`)
    // The hide asks Pinterest for this id's tags first (none, it's made up), a second's queue at most.
    const learned = await until('a hide to learn', () => js('window.dbg.state().curate.taste'), t => Object.keys(t).length > 0, 15_000)
    // Hidden before its tags were fetched: the hide waits for Pinterest's tags and learns from those.
    setCurate({ taste: {} })
    await js(`window.api.hidePin({ id: '424605071146230977', source: 'probe', tags: [] })`)
    const learnedLate = await until('a hide to learn fetched tags', () => js('window.dbg.state().curate.taste'), t => Object.keys(t).length > 0, 15_000)
    setCurate({ taste: {}, hidden: [] })
    await js(`window.dbg.useSources(['pinterest/home-decor'])`)
    await wait(resized)
    const sources = { sourced, grid: gridState, gridHid: gridHid.id, singleAgain, pinterestTags, learned, learnedLate }

    // Drag 40px right and 30px down with input events, from a point given in window coordinates.
    let opened = null
    events.on('open', link => { opened = link })
    const dragFrom = async (cx, cy, byX = 40, byY = 30) => {
      const start = win.getBounds()
      // Moves must say the button is held, as a real mouse's do; without it Chromium treats the
      // button as released and drops pointer capture after the first move.
      const mouse = (type, dx, dy) => win.webContents.sendInputEvent({
        type, button: 'left', clickCount: 1, x: cx + dx, y: cy + dy, globalX: start.x + cx + dx, globalY: start.y + cy + dy,
        modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [],
      })
      mouse('mouseDown', 0, 0)
      for (const t of [0.1, 0.25, 0.5, 0.75, 1]) { await wait(16); mouse('mouseMove', Math.round(byX * t), Math.round(byY * t)) }
      mouse('mouseUp', byX, byY)
      await wait(300)
      const end = win.getBounds()
      return { dx: end.x - start.x, dy: end.y - start.y, dw: end.width - start.width, dh: end.height - start.height }
    }
    const bounds = win.getBounds()
    const dragged = { ...(await dragFrom(Math.round(bounds.width / 2), Math.round(bounds.height / 2))), opened }
    // The edit face opens first on a fresh install; grab it by its heading, clear of the text box.
    await js('window.dbg.edit()')
    await wait(500)
    const draggedEditing = await dragFrom(Math.round(bounds.width / 2), 14 + 20)

    // Live feed at medium: 360x560 tile, the Pinterest view inset by the 6px mat under the 36px bar.
    const feedLoaded = next('feed-loaded')
    setMode('feed')
    const feedUrl = await feedLoaded
    await wait(resized)
    const live = {
      url: feedUrl,
      window: win.getBounds(),
      view: feedView().getBounds(),
      cssWidth: await feedView().webContents.executeJavaScript('innerWidth'),
      state: await js('window.dbg.state()'),
    }

    // Auto-advance in the grid holds while the cursor is over the widget and scrolls a screenful
    // when it isn't. The signed-out page is also at /, so it stands in for the home feed.
    const scrollY = () => feedView().webContents.executeJavaScript('scrollY')
    const y0 = await scrollY()
    const held = await advanceFeed({ x: live.window.x + 60, y: live.window.y + 100 })
    await wait(800)
    const yHeld = await scrollY()
    const ran = await advanceFeed({ x: -100000, y: -100000 })
    await wait(1200)
    const advanced = { y0, held, yHeld, ran, yRan: await scrollY() }

    const draggedFeed = await dragFrom(Math.round(live.window.width / 2), 14 + 18) // by the bar

    // Resize by the grip, from the top-left of the screen so the work area doesn't cap the growth.
    const a = screen.getDisplayMatching(win.getBounds()).workArea
    win.setBounds({ ...win.getBounds(), x: a.x, y: a.y })
    // The grip's centre: 14px pad, then widget.css's right: 12px / bottom: 1px, then half its 14px.
    const gripAt = () => { const b = win.getBounds(); return [b.width - 14 - 12 - 7, b.height - 14 - 1 - 7] }
    const cssWidth = () => feedView().webContents.executeJavaScript('innerWidth')
    const grown = { ...(await dragFrom(...gripAt(), 100, 60)), view: feedView().getBounds().width, cssWidth: await cssWidth() }
    // 348 + 100 + 400 = 848px of page is past 1.5 x 540, so zoom stops at 1.5 and the page widens.
    const capped = { ...(await dragFrom(...gripAt(), 400, 0)), view: feedView().getBounds().width, cssWidth: await cssWidth() }
    setMode('frame')
    await wait(resized)
    const back = { mode: (await js('window.dbg.state()')).mode, viewVisible: feedView().getVisible(), tile: tileRatio(), pin: clampRatio((await js('window.dbg.state()')).ratio) }

    setSize('small')
    await wait(resized)
    const small = { area: tileArea(), ratio: tileRatio(), pin: clampRatio((await js('window.dbg.state()')).ratio) }

    // Your home feed in the frame. The probe's session is never signed in, so on Pinterest's real
    // home page the frame should stop and ask you to sign in.
    const state = () => js('window.dbg.state()')
    setMode('frame', 'home')
    const signedOut = await until('signed-out home feed status', state, s => s.status && !s.status.startsWith('Loading'))

    // Then a stand-in for a signed-in feed (test/fixtures/grid.html): a real board's pins in
    // Pinterest's markup, at /, adding a screenful each time it's scrolled near the bottom.
    const pins = parseFeed(fs.readFileSync(path.join(__dirname, 'test', 'fixtures', 'board.rss'), 'utf8'))
      .map(p => ({ ...p, image: p.image.replace('/736x/', '/236x/') }))
    // Every page address serves the stand-in grid, so it also stands in for search results; the
    // addresses asked for are kept to check which page the frame read.
    const pagesLoaded = []
    const server = http.createServer((req, res) => {
      if (req.url !== '/pins.json') pagesLoaded.push(req.url)
      res.end(req.url === '/pins.json' ? JSON.stringify(pins) : fs.readFileSync(path.join(__dirname, 'test', 'fixtures', 'grid.html')))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    setPinterestBase(`http://127.0.0.1:${server.address().port}`)
    setMode('frame', 'boards')
    const closedOnLeave = homeView() === null
    const homeShown = next('shown')
    setMode('frame', 'home')
    await homeShown
    const firstBatch = await state()
    const paintingBetweenReads = homeView().webContents.isPainting()
    // Flip to within HOME_LOW_WATER of the end; the frame asks for more and the page scrolls on.
    for (let i = 0; i < 6; i++) {
      const shown = next('shown')
      await js('window.dbg.next()')
      await shown
    }
    const topped = await until('a second home feed batch', state, s => s.pins > firstBatch.pins)

    // Past its screen limit the home feed reloads instead of scrolling deeper, where Pinterest's
    // picks drift off your taste. A limit of 1 makes the next top-up reload.
    setHomeReloadScreens(1)
    const loadsBefore = pagesLoaded.filter(u => u === '/').length
    for (let i = 0; i < 12 && pagesLoaded.filter(u => u === '/').length === loadsBefore; i++) {
      const shown = next('shown')
      await js('window.dbg.next()')
      await shown
      await wait(300)
    }
    const reloaded = pagesLoaded.filter(u => u === '/').length - loadsBefore
    setHomeReloadScreens(8)

    // A search reads Pinterest's results page for it, in the same frame.
    const searchShown = next('shown')
    setSearch('low poly')
    await searchShown
    const searched = await state()
    const searchSwitched = next('shown')
    setSearch('ps1 horror')
    await searchSwitched
    const switched = await state()

    // A fullscreen game in front: no flip queued and the hidden page closed; after it, both come back.
    // Earlier checks leave the edit face open, which holds flips on its own.
    await js('window.dbg.closeEdit()')
    const beforeGame = await state()
    setGaming(true)
    await wait(500)
    const duringGame = { ...(await state()), pageOpen: homeView() !== null }
    setGaming(false)
    const afterGameShown = next('shown')
    await js('window.dbg.next()')
    await afterGameShown
    const afterGame = { ...(await state()), pageOpen: homeView() !== null }
    server.close()
    const home = {
      signedOut: signedOut.status,
      closedOnLeave,
      first: { pins: firstBatch.pins, image: firstBatch.current.image, link: firstBatch.current.link, title: firstBatch.current.title },
      paintingBetweenReads,
      topped: topped.pins,
      unique: new Set(topped.deck).size === topped.deck.length,
      ad: topped.deck.includes('ad-one-tap'),
      reloaded,
      search: { frame: searched.frame, search: searched.search, pins: searched.pins, page: pagesLoaded.find(u => u.startsWith('/search/')) },
      switched: { search: switched.search, pins: switched.pins, page: pagesLoaded.filter(u => u.startsWith('/search/')).at(-1) },
      game: {
        before: { flipQueued: beforeGame.flipQueued, editing: beforeGame.editing },
        during: { gaming: duringGame.gaming, flipQueued: duringGame.flipQueued, pageOpen: duringGame.pageOpen },
        after: { gaming: afterGame.gaming, flipQueued: afterGame.flipQueued, hovering: afterGame.hovering, editing: afterGame.editing, status: afterGame.status, pageOpen: afterGame.pageOpen, moved: afterGame.current.id !== duringGame.current.id },
      },
    }

    const report = {
      pins: before.pins,
      first: first.id,
      image: before.current.image,
      saved,
      bytes: saved.file ? fs.statSync(saved.file).size : 0,
      markedSaved: after.saved,
      second: second.id,
      curated,
      sources,
      fitted,
      dragged,
      draggedEditing,
      live: { url: live.url, window: [live.window.width, live.window.height], view: live.view, cssWidth: live.cssWidth, mode: live.state.mode },
      advanced,
      draggedFeed,
      grown,
      capped,
      back,
      small,
      home,
    }
    const failures = [
      report.pins > 0 || 'no pins loaded',
      report.bytes > 10_000 || `saved file too small or missing: ${JSON.stringify(saved)}`,
      report.markedSaved || 'pin not marked saved after Save',
      second.id !== first.id || 'next() showed the same pin',
      (hid.nowShowing !== hid.target && hid.hidden === 1 && hid.kept === hid.pins - 1) || `clicking Hide gave ${JSON.stringify(hid)}`,
      (muted.title && muted.kept < hid.kept) || `muting a title gave ${JSON.stringify(muted)}`,
      (curated.shape.outcome === 'status' || curated.shape.ratio <= 1.1) || `landscape only showed a pin ${curated.shape.ratio.toFixed(2)} tall per wide`,
      curated.reset.kept === curated.reset.pins || `clearing Curate keeps ${curated.reset.kept} of ${curated.reset.pins} pins`,
      ['pinterest/home-decor', 'tumblr/staff', 'bsky feed/art-new', 'r/ImaginaryLandscapes', 'DeviantArt: concept art'].every(s => sourced.bySource[s] > 0)
        || `loading the five sources gave ${JSON.stringify(sourced)}`,
      sources.grid.decks === 5 || `one source per square made ${sources.grid.decks} decks, not 5`,
      new Set(sources.grid.cells.map(c => c.source)).size === 4 || `the four squares show sources ${JSON.stringify(sources.grid.cells.map(c => c.source))}`,
      sources.grid.decoded.every(Boolean) || `a square's image didn't draw: ${JSON.stringify(sources.grid.decoded)}`,
      sources.grid.window.width === sources.grid.window.height || `the grid window is ${sources.grid.window.width}x${sources.grid.window.height}, not square`,
      sources.gridHid !== gridTarget || 'hiding a square left its picture there',
      Math.abs(sources.singleAgain.tile - sources.singleAgain.pin) < 0.03 || `back to one at a time, tile ${sources.singleAgain.tile.toFixed(3)} vs pin ${sources.singleAgain.pin.toFixed(3)}`,
      sources.pinterestTags.length > 0 || 'Pinterest gave no picture tags for a numeric pin',
      JSON.stringify(sources.learned) === JSON.stringify({ hair: -1, towel: -1, aesthetic: -1 }) || `a hide taught ${JSON.stringify(sources.learned)}`,
      (sources.learnedLate.towel === -1 && sources.learnedLate.hair === -1) || `a hide before its tags arrived taught ${JSON.stringify(sources.learnedLate)}`,
      (dragged.dx === 40 && dragged.dy === 30) || `drag moved the window by ${dragged.dx},${dragged.dy} instead of 40,30`,
      !opened || 'a drag also opened the pin',
      (draggedEditing.dx === 40 && draggedEditing.dy === 30) || `dragging the edit face moved it by ${draggedEditing.dx},${draggedEditing.dy}`,
      Math.abs(fitted.tile - fitted.pin) < 0.03 || `tile is ${fitted.tile.toFixed(3)} tall per wide, pin is ${fitted.pin.toFixed(3)}`,
      /^https:\/\/www\.pinterest\.com\//.test(live.url) || `feed loaded ${live.url}`,
      live.state.mode === 'feed' || 'widget page did not switch to feed mode',
      (live.window.width === 360 + 28 && live.window.height === 560 + 28) || `feed window is ${live.window.width}x${live.window.height}`,
      JSON.stringify(live.view) === JSON.stringify({ x: 20, y: 50, width: 348, height: 508 }) || `feed view at ${JSON.stringify(live.view)}`,
      (advanced.held === false && advanced.yHeld === advanced.y0) || `auto-advance moved the feed under the cursor: ${JSON.stringify(advanced)}`,
      (advanced.ran === true && advanced.yRan > advanced.y0 + 100) || `auto-advance didn't scroll the feed: ${JSON.stringify(advanced)}`,
      (grown.dw === 100 && grown.dh === 60 && grown.dx === 0 && grown.dy === 0) || `grip resize gave ${JSON.stringify(grown)}`,
      (grown.view === 448 && Math.abs(grown.cssWidth - 540) <= 2) || `after resize the page is ${grown.view}px showing ${grown.cssWidth} CSS px`,
      (capped.view === 848 && Math.abs(capped.cssWidth - 848 / 1.5) <= 2) || `past the zoom cap the page is ${capped.view}px showing ${capped.cssWidth} CSS px`,
      Math.abs(live.cssWidth - 540) <= 2 || `feed page is ${live.cssWidth} CSS px wide, not zoomed to 540`,
      (draggedFeed.dx === 40 && draggedFeed.dy === 30) || `dragging the feed bar moved it by ${draggedFeed.dx},${draggedFeed.dy}`,
      (back.mode === 'frame' && !back.viewVisible) || `back to frame left mode ${back.mode}, view visible ${back.viewVisible}`,
      Math.abs(back.tile - back.pin) < 0.03 || `after the feed, tile is ${back.tile.toFixed(3)} but pin is ${back.pin.toFixed(3)}`,
      Math.abs(small.area / (160 * 240) - 1) < 0.03 || `small tile area is ${small.area}, expected about ${160 * 240}`,
      Math.abs(small.ratio - small.pin) < 0.03 || `small tile ratio ${small.ratio.toFixed(3)} doesn't match pin ${small.pin.toFixed(3)}`,
      /^Sign in to Pinterest/.test(home.signedOut) || `signed out, the home feed showed "${home.signedOut}"`,
      home.closedOnLeave || 'the hidden home page stayed open after switching to boards',
      home.first.pins === 10 || `the first home feed batch had ${home.first.pins} pins, not the stand-in's first screen of 10`,
      (/^https:\/\/i\.pinimg\.com\/736x\//.test(home.first.image) && /^https:\/\/www\.pinterest\.com\/pin\/[\w-]+\/$/.test(home.first.link))
        || `home pin came through as ${JSON.stringify(home.first)}`,
      !home.paintingBetweenReads || 'the hidden home page kept painting between reads',
      home.topped === 20 || `after flipping to the end of the first batch the deck holds ${home.topped} pins, not 20`,
      home.unique || 'the home feed deck repeats a pin',
      !home.ad || 'the one-tap ad made it into the deck',
      home.reloaded >= 1 || 'the home feed never reloaded past its screen limit',
      (home.search.frame === 'search' && home.search.pins === 10 && home.search.page === '/search/pins/?q=low%20poly')
        || `searching "low poly" gave ${JSON.stringify(home.search)}`,
      (home.switched.search === 'ps1 horror' && home.switched.pins === 10 && home.switched.page === '/search/pins/?q=ps1%20horror')
        || `a second search gave ${JSON.stringify(home.switched)}`,
      home.game.before.flipQueued || `before the game check no flip was queued: ${JSON.stringify(home.game.before)}`,
      (home.game.during.gaming &&!home.game.during.flipQueued && !home.game.during.pageOpen) || `during a game the widget had ${JSON.stringify(home.game.during)}`,
      (!home.game.after.gaming && home.game.after.flipQueued && home.game.after.moved) || `after a game the widget had ${JSON.stringify(home.game.after)}`,
    ].filter(c => c !== true)
    console.log(JSON.stringify({ ...report, failures }, null, 2))
    app.exit(failures.length ? 1 : 0)
  } catch (err) {
    console.error(err)
    console.error('widget state:', await js('JSON.stringify(window.dbg?.state() ?? "no window.dbg")'))
    app.exit(1)
  }
}
