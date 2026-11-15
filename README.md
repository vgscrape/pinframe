# Pinframe

A desktop widget for Windows that works like the iPhone photo widget, fed from Pinterest. Pick what it shows from the right-click menu:

- **Your home feed** cycles through your own Pinterest recommendations, one pin at a time, in the photo frame. You need to be signed in (see below). Pinterest's home page runs hidden in the background and the frame reads the pins it lists. That page scrolls only when the frame is about to run out, and after 8 screens it reloads instead of going deeper, because further down Pinterest's picks drift away from your taste into whatever is trending. Ads are left out.
- **Search** shows Pinterest's results for anything you type, like `low poly`, ranked for your account. Pick **New search…** from the right-click menu; your last few searches are under **Recent searches**. Needs you signed in, like the home feed.
- **Boards** cycles through pins from public Pinterest boards and profiles.
- **Live feed** shows Pinterest's own page inside the widget, for signing in and browsing. **▶** scrolls it a screenful at a time. Right-click an image and choose **Save image to Pictures** to keep a copy. Links to other sites open in your browser.

**Curate** (right-click menu) controls what the frame shows, for boards and the home feed alike: skip pins you've already saved, show only portrait or only landscape pins (squares pass both), and mute words so pins whose title mentions them are skipped. Hover a pin and click the crossed-out eye in its top-left corner to hide it for good; right-clicking a pin also offers **Hide this pin**. Curate can unhide the last hidden pin or all of them.

In the frame, click **Save** to download a pin's full-size image (animated if it's a GIF) to `Pictures\Pinframe`.

## Run

```
npm install
npm start
```

`npm run shortcut` puts a **Pinframe** shortcut on your desktop. Run it again if you move this folder.

On first launch the widget flips over and asks for boards. Paste one per line: a board link (`https://www.pinterest.com/pinterest/home-decor/`), a profile link, or a username.

- **Hover** to pause and show ‹ › and Save. The scroll wheel and arrow keys also flip.
- **Click** the pin to open it on Pinterest. **Drag** to move the widget.
- **Right-click** the widget or its tray icon for size, flip speed, keep on top, start with Windows, the saved folder, and quit.

**Boards** reads Pinterest's public RSS feeds, which carry the 25 newest pins of each board or profile.

To sign in, switch to **Live feed** (or click **Sign in** on the home feed) and log in on Pinterest's page, then come back with the frame button in the bar. Email and password work, and so does the QR code, scanned with the Pinterest app on your phone. Drag the grip in the feed's bottom-right corner to make the widget wider, and the page (QR code included) scales up with it. Google sign-in doesn't open inside the widget. If your account uses Google, set a password with **Forgot password?** or use the QR code. The login is kept between launches; **Sign out of Pinterest** in the menu clears it.

## Check

```
npm test        # feed parsing against captured feeds, home feed grid reading
npm run smoke   # runs the real widget on a live board: load, save, flip, resize, home feed
npm run snap    # writes snaps/widget.png (add -- --hover, --edit, --size=small or --mode=feed)
```
