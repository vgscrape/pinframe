const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { toFeed, parseReddit, parseDeviant, saveCandidates } = require('../feed')

// Captured on 2026-11-15 from https://www.reddit.com/r/ImaginaryLandscapes/.rss and
// https://backend.deviantart.com/rss.xml?type=deviation&q=conceptart.
const redditXml = fs.readFileSync(path.join(__dirname, 'fixtures', 'reddit.rss'), 'utf8')
const deviantXml = fs.readFileSync(path.join(__dirname, 'fixtures', 'deviantart.rss'), 'utf8')

test('subreddits read their hot feed, from a link or r/name', () => {
  const feed = { kind: 'reddit', url: 'https://www.reddit.com/r/ImaginaryLandscapes/.rss', label: 'r/ImaginaryLandscapes' }
  assert.deepEqual(toFeed('r/ImaginaryLandscapes'), feed)
  assert.deepEqual(toFeed('/r/ImaginaryLandscapes'), feed)
  assert.deepEqual(toFeed('https://www.reddit.com/r/ImaginaryLandscapes/top/?t=week'), feed)
  assert.throws(() => toFeed('https://www.reddit.com/user/someone/'), /subreddit/)
})

test('DeviantArt reads an artist gallery or a word search', () => {
  assert.equal(toFeed('https://www.deviantart.com/wlop/gallery').url, 'https://backend.deviantart.com/rss.xml?type=deviation&q=gallery%3Awlop')
  assert.equal(toFeed('da: concept art').url, 'https://backend.deviantart.com/rss.xml?type=deviation&q=concept%20art')
  assert.equal(toFeed('https://www.deviantart.com/search?q=matte+painting').label, 'DeviantArt: matte painting')
})

test('reddit posts come through with the full image, subreddit and author as tags', () => {
  const pins = parseReddit(redditXml, 'r/ImaginaryLandscapes')
  assert.equal(pins.length, 25)
  assert.deepEqual(pins[0], {
    id: 'rd_1xwtnfr',
    link: 'https://www.reddit.com/r/ImaginaryLandscapes/comments/1xwtnfr/outer_limits_by_josh_white/',
    title: 'Outer Limits by Josh White',
    image: 'https://i.redd.it/vgqht036mr1i1.jpeg',
    source: 'r/ImaginaryLandscapes',
    tags: ['r/ImaginaryLandscapes', 'u/One_Giant_Nostril'],
  })
})

test('reddit text posts with no image are left out', () => {
  const xml = `<feed><entry><author><name>/u/a</name></author><category term="Art"/><content type="html">&lt;p&gt;just words&lt;/p&gt;</content>
    <id>t3_abc</id><link href="https://www.reddit.com/r/Art/comments/abc/x/" /><title>x</title></entry></feed>`
  assert.deepEqual(parseReddit(xml, 'r/Art'), [])
})

test('deviations come through at full size, tagged with the artist', () => {
  const pins = parseDeviant(deviantXml, 'DeviantArt: conceptart')
  assert.equal(pins.length, 60)
  assert.equal(pins[0].id, 'da_1396162758')
  assert.equal(pins[0].title, 'Exploration- Barrens')
  assert.match(pins[0].image, /^https:\/\/images-wixmp-[0-9a-f]+\.wixmp\.com\/f\/.+\.jpg\?token=/)
  assert.deepEqual(pins[0].tags, ['StylusRonin'])
  assert.ok(pins.every(p => saveCandidates(p.image)[0] === p.image))
})

test('adult-rated deviations are left out', () => {
  const xml = `<rss><item><title>x</title><link>https://www.deviantart.com/a/art/x-1</link><media:rating>adult</media:rating>
    <media:content url="https://images-wixmp-ab.wixmp.com/f/x.jpg" medium="image"/></item></rss>`
  assert.deepEqual(parseDeviant(xml, 'da'), [])
})

const { parseTumblr } = require('../feed')
// Captured on 2026-11-15 from https://staff.tumblr.com/rss.
const tumblrXml = fs.readFileSync(path.join(__dirname, 'fixtures', 'tumblr.rss'), 'utf8')

test('Tumblr blogs read their feed, from a link, a subdomain or tumblr: name', () => {
  const feed = { kind: 'tumblr', url: 'https://staff.tumblr.com/rss', label: 'tumblr/staff' }
  assert.deepEqual(toFeed('tumblr: staff'), feed)
  assert.deepEqual(toFeed('https://staff.tumblr.com/'), feed)
  assert.deepEqual(toFeed('https://www.tumblr.com/staff'), feed)
  assert.throws(() => toFeed('https://www.tumblr.com/tagged/concept-art'), /no feed/)
  assert.throws(() => toFeed('https://www.instagram.com/someone/'), /Instagram/)
})

test('each image in a Tumblr post is its own picture, tagged with the post tags', () => {
  const pins = parseTumblr(tumblrXml, 'tumblr/staff')
  const first = pins.filter(p => p.id.startsWith('tb_828009069026721792_'))
  assert.equal(first.length, 4)
  assert.equal(first[0].title, 'Premium just got better')
  assert.deepEqual(first[0].tags, ['tumblr/staff', 'tumblr premium', 'new features'])
  assert.match(first[0].image, /^https:\/\/64\.media\.tumblr\.com\/.+\/s640x960\//)
  // Text-only posts bring nothing.
  assert.ok(!pins.some(p => p.id.startsWith('tb_832577330595643392_')))
  assert.equal(saveCandidates(first[0].image)[0], first[0].image.replace('/s640x960/', '/s2048x3072/'))
})

const { parseBluesky } = require('../feed')
// Captured on 2026-11-15 from the "Artists: Trending" feed (at://did:plc:y7crv2yh74s7qhmtx3mvbgv5/app.bsky.feed.generator/art-new).
const blueskyJson = fs.readFileSync(path.join(__dirname, 'fixtures', 'bluesky-feed.json'), 'utf8')

test('Bluesky accounts and custom feeds, from a link or bsky: handle', () => {
  assert.equal(toFeed('bsky: @halgalaz.bsky.social').label, 'bsky/halgalaz.bsky.social')
  assert.match(toFeed('https://bsky.app/profile/halgalaz.bsky.social').url, /getAuthorFeed\?actor=halgalaz\.bsky\.social&filter=posts_with_media/)
  assert.match(toFeed('https://bsky.app/profile/did:plc:y7crv2yh74s7qhmtx3mvbgv5/feed/art-new').url, /getFeed\?feed=at%3A%2F%2Fdid%3Aplc%3Ay7crv2yh74s7qhmtx3mvbgv5/)
  // A feed link by handle is resolved to a DID before it's read.
  assert.deepEqual(toFeed('https://bsky.app/profile/bsky.app/feed/whats-hot'), { kind: 'bluesky', actor: 'bsky.app', rkey: 'whats-hot', url: null, label: 'bsky feed/whats-hot' })
  assert.throws(() => toFeed('https://x.com/someone'), /X has no public feed/)
})

test('Bluesky posts bring every image, tagged with the poster and hashtags; adult-labelled ones stay out', () => {
  const pins = parseBluesky(blueskyJson, 'bsky feed/art-new')
  assert.deepEqual(pins[0].tags, ['bsky feed/art-new', '@halgalaz.bsky.social', '#art', '#fanart', '#zelda'])
  assert.match(pins[0].image, /^https:\/\/cdn\.bsky\.app\/img\/feed_fullsize\//)
  assert.equal(pins[0].link, 'https://bsky.app/profile/halgalaz.bsky.social/post/3n2feyoyanc2q')
  assert.ok(!pins.some(p => p.tags.includes('@kaibootsu.bsky.social')), 'the post labelled sexual came through')
  assert.ok(pins.some(p => p.tags.includes('@crispy-ghee.bsky.social')), 'the gallery post is missing')
})
