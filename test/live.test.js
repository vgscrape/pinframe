const { test } = require('node:test')
const assert = require('node:assert/strict')
const { classifyNavigation, pinFromImage, pinsFromGrid } = require('../live')

test('pinterest pages stay in the feed view, on any regional domain', () => {
  assert.equal(classifyNavigation('https://www.pinterest.com/pin/424605071146230977/'), 'pinterest')
  assert.equal(classifyNavigation('https://uk.pinterest.com/'), 'pinterest')
  assert.equal(classifyNavigation('https://www.pinterest.co.uk/ideas/'), 'pinterest')
})

test('sign-in providers stay in the view so the login completes there', () => {
  assert.equal(classifyNavigation('https://accounts.google.com/o/oauth2/auth?client_id=x'), 'login')
  assert.equal(classifyNavigation('https://www.facebook.com/v12.0/dialog/oauth?x=1'), 'login')
  assert.equal(classifyNavigation('https://appleid.apple.com/auth/authorize'), 'login')
})

test('other sites go to your browser; non-web schemes go nowhere', () => {
  assert.equal(classifyNavigation('https://www.etsy.com/listing/123'), 'external')
  assert.equal(classifyNavigation('http://example.com/'), 'external')
  assert.equal(classifyNavigation('https://notpinterest.com/'), 'external')
  assert.equal(classifyNavigation('file:///C:/Windows/win.ini'), 'block')
  assert.equal(classifyNavigation('not a url'), 'block')
})

test('a right-clicked feed image becomes a pin, named by the pin it links to', () => {
  assert.deepEqual(
    pinFromImage({
      srcURL: 'https://i.pinimg.com/236x/9a/95/b6/9a95b6ef9aa358907c5947e6f80eb86f.jpg',
      linkURL: 'https://www.pinterest.com/pin/424605071146230977/',
      altText: 'Cabin kitchen',
    }),
    { id: '424605071146230977', title: 'Cabin kitchen', image: 'https://i.pinimg.com/236x/9a/95/b6/9a95b6ef9aa358907c5947e6f80eb86f.jpg' },
  )
})

test('an image outside a pin link is named by its image hash', () => {
  assert.deepEqual(
    pinFromImage({ srcURL: 'https://i.pinimg.com/474x/9a/95/b6/9a95b6ef9aa358907c5947e6f80eb86f.jpg', linkURL: '', altText: '' }),
    { id: '9a95b6ef9aa358907c5947e6f80eb86f', title: '', image: 'https://i.pinimg.com/474x/9a/95/b6/9a95b6ef9aa358907c5947e6f80eb86f.jpg' },
  )
})

// Grid items as the home feed's page shows them, in the shapes measured on a signed-in feed.
const gridItem = (over = {}) => ({
  href: '/pin/424605071146230977/',
  label: 'Cabin kitchen pin page',
  src: 'https://i.pinimg.com/236x/9a/95/b6/9a95b6ef9aa358907c5947e6f80eb86f.jpg',
  ad: false,
  ...over,
})

test('a home feed grid item becomes a pin, at the size the frame shows', () => {
  assert.deepEqual(pinsFromGrid([gridItem()]), [{
    id: '424605071146230977',
    link: 'https://www.pinterest.com/pin/424605071146230977/',
    title: 'Cabin kitchen',
    image: 'https://i.pinimg.com/736x/9a/95/b6/9a95b6ef9aa358907c5947e6f80eb86f.jpg',
  }])
})

test('an untitled pin gets no title rather than the word Untitled', () => {
  assert.equal(pinsFromGrid([gridItem({ label: 'Untitled pin page' })])[0].title, '')
})

test('ads, pins without a link and pins without a still image are left out', () => {
  const ad = gridItem({ href: 'https://www.pinterest.com/pin/536891047215882350/?n=1&epik=dj0y', ad: true })
  const noLink = gridItem({ href: '' })
  const noImage = gridItem({ src: '' })
  const videoOnly = gridItem({ src: 'https://v1.pinimg.com/videos/mc/hls/ab/cd/ef/abcdef.m3u8' })
  assert.deepEqual(pinsFromGrid([ad, noLink, noImage, videoOnly]), [])
})
