# Pinframe

A desktop widget for Windows that works like the iPhone photo widget, fed from Pinterest, Reddit, DeviantArt, Tumblr and Bluesky. Pick what it shows from the right-click menu:

- **Your home feed** cycles through your own Pinterest recommendations, one pin at a time, in the photo frame. You need to be signed in (see below). Pinterest's home page runs hidden in the background and the frame reads the pins it lists. That page scrolls only when the frame is about to run out, and after 8 screens it reloads instead of going deeper, because further down Pinterest's picks drift away from your taste into whatever is trending. Ads are left out.
- **Search** shows Pinterest's results for anything you type, like `low poly`, ranked for your account. Pick **New search…** from the right-click menu; your last few searches are under **Recent searches**. Needs you signed in, like the home feed.
- **Boards** cycles through your sources: public Pinterest boards and profiles, subreddits (`r/ImaginaryLandscapes`), DeviantArt artists (their gallery link) and DeviantArt searches (`da: concept art`), Tumblr blogs (`name.tumblr.com`), and Bluesky accounts or custom feeds (`bsky.app/profile/...` links, like the Artists: Trending feed), all mixed. Instagram and X can't be added: neither has anything public to read without signing in.
- **Live feed** shows Pinterest's own page inside the widget, for signing in and browsing. **▶** scrolls it a screenful at a time. Right-click an image and choose **Save image to Pictures** to keep a copy. Links to other sites open in your browser.

While a fullscreen game (or any fullscreen window, like a video) is in front, the widget pauses: no flips, no loading, animated pins hold still, and the hidden Pinterest page closes. It picks up again when you leave the game.

**Layout** (right-click menu) shows one picture at a time, or four in a 2×2 square: mixed from everything, or one source per square. One square changes each interval.

**Curate** (right-click menu) controls what the frame shows, for every source: skip memes and text posts (on by default; it goes by tags and titles like Memes, Quotes, Tweets, Relatable), skip pins you've already saved, show only portrait or only landscape pins (squares pass both), and mute words so pins whose title or tags mention them are skipped.

Hovering a pin shows its tags under it: Pinterest's own picture tags for home feed and profile pins, the subreddit and poster for Reddit, the artist for DeviantArt, the post's tags on Tumblr, the poster and hashtags on Bluesky. Click a tag to mute it; right-click a pin for **Mute** with all its tags.

Click the crossed-out eye in a pin's top-left corner (or **Hide this pin** on right-click) to hide it for good. Hiding also teaches it, word by word, since tags vary ("Funny Quotes", "Relatable Quotes"): each hide marks down every word in the pin's tags, pins with marked-down words show up less, and once two of a pin's words have been hidden three times it stops showing. A pin hidden before its tags arrive waits for them, so the hide still counts. Words on more than a fifth of what's loaded (like art on an art feed) don't count, since they say nothing about the kind of picture. Hiding a Pinterest pin also sends Pinterest's own **See less** for it on your account, so your home feed learns too (unhiding in Pinframe doesn't undo that). Saving marks tags back up. Curate can unhide the last hidden pin or all of them, and forget what hiding learned.

In the frame, click **Save** to download a pin's full-size image (animated if it's a GIF) to `Pictures\Pinframe`.

## Run

```
npm install
npm start
```

`npm run shortcut` puts a **Pinframe** shortcut in the Start menu. Run it again if you move this folder.

On first launch the widget flips over and asks for sources. Paste one per line: a board link (`https://www.pinterest.com/pinterest/home-decor/`), a profile link or username, `r/subreddit`, a DeviantArt artist link, `da: search words`, a Tumblr blog, or a Bluesky account or feed link.

- **Hover** to pause and show ‹ › and Save. The scroll wheel and arrow keys also flip.
- **Click** the pin to open it on Pinterest. **Drag** to move the widget.
- **Right-click** the widget or its tray icon for size, flip speed, keep on top, start with Windows, the saved folder, and quit.

**Boards** reads public feeds, no accounts or keys: Pinterest's RSS (the 25 newest pins of a board or profile), a subreddit's hot posts (25), DeviantArt's search feed (60), a Tumblr blog's 20 newest posts, and Bluesky's open API (50 posts). Adult-rated DeviantArt work and adult-labelled Bluesky posts are left out. Reddit limits how often its feeds are read, so Pinframe asks for one subreddit at a time and keeps each for 25 minutes.

To sign in, switch to **Live feed** (or click **Sign in** on the home feed) and log in on Pinterest's page, then come back with the frame button in the bar. Email and password work, and so does the QR code, scanned with the Pinterest app on your phone. Drag the grip in the feed's bottom-right corner to make the widget wider, and the page (QR code included) scales up with it. Google sign-in doesn't open inside the widget. If your account uses Google, set a password with **Forgot password?** or use the QR code. The login is kept between launches; **Sign out of Pinterest** in the menu clears it.

## Check

```
npm test        # feed parsing against captured feeds, curate and hiding's learning, home feed grid reading
npm run smoke   # runs the real widget on live sources: load, save, flip, curate, Reddit and DeviantArt, four at a time, resize, home feed
npm run snap    # writes snaps/widget.png (add -- --hover, --edit, --size=small, --mode=feed or --layout=grid|sources)
```
