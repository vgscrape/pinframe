// Every source is a public feed, read without an API key or account:
//   Pinterest   RSS for profiles (/<user>/feed.rss) and boards (/<user>/<board>.rss): the 25 newest
//               pins, each as a 236px thumbnail inside the item's description HTML.
//   Reddit      Atom for a subreddit (/r/<name>/.rss): 25 hot posts, the full image linked as [link].
//               Reddit answers 429 to anything faster than about one request every few seconds.
//   DeviantArt  RSS search (backend.deviantart.com/rss.xml?q=...): 60 deviations with the full image
//               in media:content. Its tag: search ignores the tag, so words are searched as text.
// Every pin comes out as { id, link, title, image, source, tags }; Reddit and DeviantArt ids are
// prefixed so they can't collide with Pinterest's.

// Profile feeds give pins numeric ids; board feeds give opaque ones like "e1_AfqPShxp...".
const PIN_ID = /^[A-Za-z0-9_-]+$/

// First path segments on pinterest.com that are site pages, not usernames.
const SITE_PAGES = new Set(['pin', 'search', 'ideas', 'today', 'explore', 'settings', 'business', 'videos'])

const DEVIANT_RSS = 'https://backend.deviantart.com/rss.xml?type=deviation&q='

function toFeed(input) {
  const raw = input.trim()
  const reddit = raw.match(/^(?:https?:\/\/(?:[a-z]+\.)?reddit\.com)?\/?r\/([A-Za-z0-9_]{2,21})\b/i)
  if (reddit) return { kind: 'reddit', url: `https://www.reddit.com/r/${reddit[1]}/.rss`, label: `r/${reddit[1]}` }
  const words = raw.match(/^(?:da|deviantart):\s*(.+)$/i)
  if (words) return { kind: 'deviantart', url: DEVIANT_RSS + encodeURIComponent(words[1].trim()), label: `DeviantArt: ${words[1].trim()}` }
  let path = raw.replace(/^@/, '')
  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw)
    if (/(^|\.)deviantart\.com$/i.test(url.hostname)) {
      if (url.searchParams.get('q')) return toFeed(`da: ${url.searchParams.get('q')}`)
      const artist = url.pathname.split('/').filter(Boolean)[0]
      if (!artist || !/^[A-Za-z0-9-]{1,40}$/.test(artist)) throw new Error(`Paste a DeviantArt artist's link, or "da: search words": ${raw}`)
      return { kind: 'deviantart', url: DEVIANT_RSS + encodeURIComponent(`gallery:${artist}`), label: artist }
    }
    if (/(^|\.)reddit\.com$/i.test(url.hostname)) throw new Error(`Paste a subreddit link like reddit.com/r/ImaginaryLandscapes: ${raw}`)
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
    return { kind: 'pinterest', url: `https://www.pinterest.com/${user}/feed.rss`, label: user }
  }
  // Board slugs can arrive percent-encoded or raw (non-Latin board names); normalise to encoded.
  const slug = encodeURIComponent(decodeURIComponent(board))
  return { kind: 'pinterest', url: `https://www.pinterest.com/${user}/${slug}.rss`, label: `${user}/${board}` }
}

// source is the feed's label, carried on each pin so a grid cell can follow one source and so
// hiding can learn which sources you pass over.
function parseFeed(xml, source = '') {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? []
  return items.flatMap(item => {
    const link = text(item, 'link')
    const src = text(item, 'description').match(/<img[^>]*\ssrc="([^"]+)"/)?.[1]
    const id = link.match(/\/pin\/([A-Za-z0-9_-]+)/)?.[1]
    if (!id || !src) return []
    return [{ id, link, title: text(item, 'title'), image: src.replace(/\/\d+x\//, '/736x/'), source, tags: source ? [source] : [] }]
  })
}

// Posts without an image of their own (text, links, videos, galleries) are left out, except that a
// gallery's first picture comes through as Reddit's preview of it.
function parseReddit(xml, source) {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? []
  return entries.flatMap(entry => {
    const id = entry.match(/<id>t3_([a-z0-9]+)<\/id>/)?.[1]
    const html = decodeEntities(text(entry, 'content'))
    const full = html.match(/<a href="(https:\/\/i\.redd\.it\/[^"]+\.(?:jpe?g|png|gif|webp))">\[link\]/i)?.[1]
    const preview = decodeEntities(entry.match(/<media:thumbnail url="([^"]+)"/)?.[1] ?? '')
    const image = full ?? (/^https:\/\/(preview|external-preview)\.redd\.it\//.test(preview) && /\/gallery\//.test(html) ? preview : null)
    if (!id || !image) return []
    const sub = entry.match(/<category term="([^"]+)"/)?.[1]
    const author = text(entry, 'name').replace(/^\/u\//, '')
    return [{
      id: `rd_${id}`, link: entry.match(/<link href="([^"]+)"/)?.[1] ?? '', title: text(entry, 'title'), image, source,
      tags: [sub ? `r/${sub}` : source, author && `u/${author}`].filter(Boolean),
    }]
  })
}

function parseDeviant(xml, source) {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? []
  return items.flatMap(item => {
    if (text(item, 'media:rating') === 'adult') return []
    const link = text(item, 'link')
    const id = link.match(/-(\d+)$/)?.[1]
    const image = decodeEntities(item.match(/<media:content url="([^"]+)"[^>]*medium="image"/)?.[1] ?? '')
    if (!id || !image) return []
    const artist = item.match(/<media:credit role="author"[^>]*>([^<]+)</)?.[1]
    const keywords = text(item, 'media:keywords').split(/[\s,]+/).filter(Boolean)
    return [{ id: `da_${id}`, link, title: text(item, 'title'), image, source, tags: [artist, ...keywords].filter(Boolean) }]
  })
}

const PARSERS = { pinterest: parseFeed, reddit: parseReddit, deviantart: parseDeviant }
const parseSource = (feed, xml) => PARSERS[feed.kind](xml, feed.label)

// Every size of a pin lives at the same hash path: /236x/, /736x/, /originals/.
function atSize(image, size) {
  const url = new URL(image)
  if (url.hostname !== 'i.pinimg.com') throw new Error(`Pin images come from i.pinimg.com, not ${url.hostname}`)
  return image.replace(/\/(\d+x|originals)\//, `/${size}/`)
}

// The original upload is the sharpest copy, but its extension isn't in the feed and some
// originals answer 403, so Save walks this list and keeps the first that downloads.
// Where each source keeps its images. Save and the widget page fetch only from these.
const IMAGE_HOST = /^(i\.pinimg\.com|i\.redd\.it|(external-)?preview\.redd\.it|images-wixmp-[0-9a-f]+\.wixmp\.com)$/

function saveCandidates(image) {
  const host = new URL(image).hostname
  if (!IMAGE_HOST.test(host)) throw new Error(`Images come from Pinterest, Reddit or DeviantArt, not ${host}`)
  // Reddit and DeviantArt feeds already link the full-size image.
  if (host !== 'i.pinimg.com') return [image]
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
  // Attributes allowed, as on Reddit's <content type="html">.
  const inner = item.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`))?.[1] ?? ''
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

module.exports = { PIN_ID, toFeed, parseFeed, parseReddit, parseDeviant, parseSource, saveCandidates, gifOriginal, savedName, idFromSavedName }
