// Pinterest publishes RSS for public profiles (/<user>/feed.rss) and boards (/<user>/<board>.rss),
// no API key needed. Each feed carries only the 25 newest pins, each as a 236px thumbnail inside
// the item's description HTML.

// Profile feeds give pins numeric ids; board feeds give opaque ones like "e1_AfqPShxp...".
const PIN_ID = /^[A-Za-z0-9_-]+$/

// First path segments on pinterest.com that are site pages, not usernames.
const SITE_PAGES = new Set(['pin', 'search', 'ideas', 'today', 'explore', 'settings', 'business', 'videos'])

function toFeed(input) {
  const raw = input.trim()
  let path = raw.replace(/^@/, '')
  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw)
    if (url.hostname === 'pin.it') throw new Error(`pin.it short links can't be read. Open ${raw} and copy the board's address instead.`)
    if (!/(^|\.)pinterest\.[a-z.]+$/i.test(url.hostname)) throw new Error(`Not a Pinterest link: ${raw}`)
    path = url.pathname
  }

  const [user, board] = path.replace(/\.rss$/i, '').split('/').filter(Boolean)
  if (user === 'pin') throw new Error(`That's a single pin. Paste a board or profile link instead.`)
  if (SITE_PAGES.has(user)) throw new Error(`Pinterest has no feed for its ${user} pages. Paste a board or profile link.`)
  if (!user || !/^[A-Za-z0-9_.-]{1,30}$/.test(user)) throw new Error(`"${raw}" isn't a Pinterest username, profile link or board link.`)

  // Profile tabs (_saved, _created) and the profile feed itself all map to the profile feed.
  if (!board || board.startsWith('_') || board === 'feed') {
    return { url: `https://www.pinterest.com/${user}/feed.rss`, label: user }
  }
  // Board slugs can arrive percent-encoded or raw (non-Latin board names); normalise to encoded.
  const slug = encodeURIComponent(decodeURIComponent(board))
  return { url: `https://www.pinterest.com/${user}/${slug}.rss`, label: `${user}/${board}` }
}

function parseFeed(xml) {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? []
  return items.flatMap(item => {
    const link = text(item, 'link')
    const src = text(item, 'description').match(/<img[^>]*\ssrc="([^"]+)"/)?.[1]
    const id = link.match(/\/pin\/([A-Za-z0-9_-]+)/)?.[1]
    if (!id || !src) return []
    return [{ id, link, title: text(item, 'title'), image: src.replace(/\/\d+x\//, '/736x/') }]
  })
}

// Every size of a pin lives at the same hash path: /236x/, /736x/, /originals/.
function atSize(image, size) {
  const url = new URL(image)
  if (url.hostname !== 'i.pinimg.com') throw new Error(`Pin images come from i.pinimg.com, not ${url.hostname}`)
  return image.replace(/\/(\d+x|originals)\//, `/${size}/`)
}

// The original upload is the sharpest copy, but its extension isn't in the feed and some
// originals answer 403, so Save walks this list and keeps the first that downloads.
function saveCandidates(image) {
  const original = atSize(image, 'originals')
  const still = atSize(image, '736x').replace(/\.gif$/, '.jpg')
  if (original.endsWith('.gif')) return [original, still]
  return [...['.jpg', '.png', '.gif'].map(ext => original.replace(/\.\w+$/, ext)), still]
}

// Feeds only carry a still thumbnail. An animated pin's upload is kept as a .gif original,
// so its existence is what marks the pin as animated.
function gifOriginal(image) {
  return atSize(image, 'originals').replace(/\.\w+$/, '.gif')
}

// The id goes in parentheses because ids can contain dashes, which would blur into the slug.
function savedName(pin, ext) {
  const slug = pin.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-+|-+$/g, '')
  return `${slug || 'pin'} (${pin.id}).${ext}`
}

function idFromSavedName(name) {
  return name.match(/\(([A-Za-z0-9_-]+)\)\.\w+$/)?.[1] ?? null
}

function text(item, tag) {
  const inner = item.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? ''
  const cdata = inner.match(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/)
  return (cdata ? cdata[1] : decodeEntities(inner)).trim()
}

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

module.exports = { PIN_ID, toFeed, parseFeed, saveCandidates, gifOriginal, savedName, idFromSavedName }
