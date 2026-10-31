// Rules for the live feed view: what stays inside the widget, what goes to your browser, and
// how a right-clicked image becomes a pin to save.

// Pinterest's own sign-in options. Their pages must stay in the view (or its popups) so the
// login cookie lands in the feed's session rather than in your browser.
const LOGIN_HOSTS = new Set(['accounts.google.com', 'www.facebook.com', 'm.facebook.com', 'facebook.com', 'appleid.apple.com'])

function classifyNavigation(href) {
  let url
  try {
    url = new URL(href)
  } catch {
    return 'block'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'block'
  if (/(^|\.)pinterest\.[a-z.]+$/i.test(url.hostname)) return 'pinterest'
  if (LOGIN_HOSTS.has(url.hostname)) return 'login'
  return 'external'
}

function pinFromImage({ srcURL, linkURL, altText }) {
  const id = linkURL?.match(/\/pin\/([A-Za-z0-9_-]+)/)?.[1] ?? srcURL.match(/\/([0-9a-f]{16,})\.\w+$/)?.[1]
  if (!id) throw new Error(`Can't tell which pin ${srcURL} belongs to`)
  return { id, title: altText ?? '', image: srcURL }
}

// The frame's home feed: pins read off Pinterest's own home page. Each grid item gives its pin
// link, the link's label ("<title> pin page", or "Untitled pin page"), its thumbnail, and whether
// it's a one-tap ad, which links straight to the advertiser and is left out.
const STILL = /^https:\/\/i\.pinimg\.com\/\d+x\//

function pinsFromGrid(items) {
  return items.flatMap(({ href, label, src, ad }) => {
    const id = href.match(/\/pin\/([A-Za-z0-9_-]+)/)?.[1]
    if (ad || !id || !STILL.test(src)) return []
    const title = label.replace(/ pin page$/, '')
    return [{ id, link: `https://www.pinterest.com/pin/${id}/`, title: title === 'Untitled' ? '' : title, image: src.replace(STILL, 'https://i.pinimg.com/736x/') }]
  })
}

module.exports = { classifyNavigation, pinFromImage, pinsFromGrid }
