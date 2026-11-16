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
