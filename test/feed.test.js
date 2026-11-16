const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { toFeed, parseFeed, saveCandidates, gifOriginal, savedName, idFromSavedName } = require('../feed')

// Captured on 2026-10-29 from https://www.pinterest.com/pinterest/feed.rss and .../pinterest/home-decor.rss.
const profileXml = fs.readFileSync(path.join(__dirname, 'fixtures', 'profile.rss'), 'utf8')
const boardXml = fs.readFileSync(path.join(__dirname, 'fixtures', 'board.rss'), 'utf8')

test('a bare username reads the profile feed', () => {
  assert.deepEqual(toFeed('pinterest'), { kind: 'pinterest', url: 'https://www.pinterest.com/pinterest/feed.rss', label: 'pinterest' })
  assert.equal(toFeed('@pinterest').url, 'https://www.pinterest.com/pinterest/feed.rss')
})

test('user/board and board links read the board feed', () => {
  const board = 'https://www.pinterest.com/pinterest/home-decor.rss'
  assert.equal(toFeed('pinterest/home-decor').url, board)
  assert.equal(toFeed('https://www.pinterest.com/pinterest/home-decor/').url, board)
  assert.equal(toFeed('https://uk.pinterest.com/pinterest/home-decor/').url, board)
  assert.equal(toFeed('https://www.pinterest.co.uk/pinterest/home-decor/kitchens/').url, board)
  assert.equal(toFeed(board).url, board)
  assert.equal(toFeed('pinterest/home-decor').label, 'pinterest/home-decor')
})

test('profile links, including their tabs, read the profile feed', () => {
  const profile = 'https://www.pinterest.com/pinterest/feed.rss'
  assert.equal(toFeed('https://www.pinterest.com/pinterest/').url, profile)
  assert.equal(toFeed('https://www.pinterest.com/pinterest/_saved/').url, profile)
  assert.equal(toFeed(profile).url, profile)
})

test('links that have no feed are refused with a reason', () => {
  assert.throws(() => toFeed('https://www.pinterest.com/pin/424605071146230977/'), /single pin/)
  assert.throws(() => toFeed('https://pin.it/3xYz'), /pin\.it/)
  assert.throws(() => toFeed('https://example.com/pinterest/home-decor/'), /Not a Pinterest link/)
  assert.throws(() => toFeed('https://www.pinterest.com/search/pins/?q=cabins'), /search/)
  assert.throws(() => toFeed('not a user!'), /username/)
})

test('parses every pin in a real profile feed', () => {
  const pins = parseFeed(profileXml, 'pinterest')
  assert.equal(pins.length, 25)
  assert.deepEqual(pins[0], {
    id: '424605071146230977',
    link: 'https://www.pinterest.com/pin/424605071146230977/',
    title: '',
    image: 'https://i.pinimg.com/736x/9a/95/b6/9a95b6ef9aa358907c5947e6f80eb86f.jpg',
    source: 'pinterest',
    tags: ['pinterest'],
  })
  assert.equal(pins[1].title, 'Red Light Therapy Devices for Skin & Hair | HigherDOSE')
})

test('parses board feeds, whose pins have opaque ids instead of numbers', () => {
  const pins = parseFeed(boardXml)
  // 26 items; one is a removed pin (CgHDBRHr) with an empty img src, which gets skipped.
  assert.equal(pins.length, 25)
  assert.ok(!pins.some(p => p.id === 'CgHDBRHr'))
  assert.equal(pins[0].id, 'e1_AfqPShxpXGcwPgpv7hxtFrbEXEv1MX4vJr4JVUSpWZcnL1REl4dx')
  assert.equal(pins[0].link, 'https://www.pinterest.com/pin/e1_AfqPShxpXGcwPgpv7hxtFrbEXEv1MX4vJr4JVUSpWZcnL1REl4dx/')
  assert.equal(pins[0].image, 'https://i.pinimg.com/736x/58/77/55/587755771f50b3bce158a544c9597a91.jpg')
})

test('saved file names round-trip the pin id, even ids with dashes', () => {
  const pin = { id: 'e1_Afq-PSh', title: 'Red Light Therapy Devices for Skin & Hair | HigherDOSE' }
  assert.equal(savedName(pin, 'jpg'), 'red-light-therapy-devices-for-skin-hair-higherdo (e1_Afq-PSh).jpg')
  assert.equal(savedName({ id: '424605071146230977', title: '' }, 'png'), 'pin (424605071146230977).png')
  assert.equal(idFromSavedName('red-light (e1_Afq-PSh).jpg'), 'e1_Afq-PSh')
  assert.equal(idFromSavedName('holiday photo.jpg'), null)
})

test('reads descriptions wrapped in CDATA', () => {
  const xml = `<rss><channel><item><title><![CDATA[Cabin]]></title><link>https://www.pinterest.com/pin/12/</link>
    <description><![CDATA[<a href="x"><img src="https://i.pinimg.com/236x/aa/bb/cc/abc.png"></a>]]></description></item></channel></rss>`
  assert.deepEqual(parseFeed(xml), [
    { id: '12', link: 'https://www.pinterest.com/pin/12/', title: 'Cabin', image: 'https://i.pinimg.com/736x/aa/bb/cc/abc.png', source: '', tags: [] },
  ])
})

test('save tries the original upload before the 736px copy', () => {
  assert.deepEqual(saveCandidates('https://i.pinimg.com/736x/9a/95/b6/9a95b6ef.jpg'), [
    'https://i.pinimg.com/originals/9a/95/b6/9a95b6ef.jpg',
    'https://i.pinimg.com/originals/9a/95/b6/9a95b6ef.png',
    'https://i.pinimg.com/originals/9a/95/b6/9a95b6ef.gif',
    'https://i.pinimg.com/736x/9a/95/b6/9a95b6ef.jpg',
  ])
  assert.throws(() => saveCandidates('https://evil.example/736x/a.jpg'), /not evil\.example/)
})

test('an animated pin saves its gif first, then falls back to the still', () => {
  assert.deepEqual(saveCandidates('https://i.pinimg.com/originals/9a/95/b6/9a95b6ef.gif'), [
    'https://i.pinimg.com/originals/9a/95/b6/9a95b6ef.gif',
    'https://i.pinimg.com/736x/9a/95/b6/9a95b6ef.jpg',
  ])
})

test('a pin animated original lives at the same hash with a .gif extension', () => {
  assert.equal(gifOriginal('https://i.pinimg.com/736x/9a/95/b6/9a95b6ef.jpg'), 'https://i.pinimg.com/originals/9a/95/b6/9a95b6ef.gif')
  assert.throws(() => gifOriginal('https://evil.example/736x/a.jpg'), /i\.pinimg\.com/)
})
