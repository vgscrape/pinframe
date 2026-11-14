# Pinframe design

**Subject:** a photo-frame widget on a Windows 11 desktop that shows one Pinterest pin at a time.
**One job:** put a pin in front of you, and keep it with one click.
**Brief:** "like the photo widget on iPhone", so the photo runs edge to edge with rounded corners and almost no chrome.

## Decisions

- **Shape:** the tile takes each pin's own proportions, so nothing is cropped. Each size is a fixed area (small 160×240, medium 220×330, large 300×450, extra large 400×600 as 2:3, matching iOS's sizes; extra large is iPad's), so a landscape pin grows wider instead of shrinking to a strip. Height/width is clamped to 0.5–2.2 so panoramas and long infographics stay tiles. The frame reshapes in 240ms during the crossfade, keeping the corner nearest the screen corner fixed.
- **Radius:** 12% of the size's nominal 2:3 width (about iOS's widget corner proportion). It's tied to the size setting, not to each pin, so it holds steady between flips.
- **Colour:** the chrome is monochrome so the pins supply all the colour.
  - `--ink #121316`: the tile behind images while loading, and the Save label
  - `--paper #f7f6f2`: Save pill fill and the light edit face
  - `--scrim rgba(10,10,12,.62)`: bottom gradient under the controls, there only so white controls read on any photo
  - `--hairline rgba(255,255,255,.22)`: rims on the round nav buttons and the Saved state
  - `--problem #b3261e` (dark mode `#ff8a80`): feed and input errors
- **Type:** Segoe UI Variable, the Windows 11 shell face, so the widget reads as part of the desktop rather than a web page. Weights: 600 for the Save label and the edit heading, 400 for the rest.
- **Spacing:** a 4px base step.
- **Shadow:** one soft drop shadow under the tile. Frameless transparent windows get no OS shadow, so the window carries a 14px transparent margin for it.
- **Chrome:** hidden until you hover. Then a scrim rises from the bottom with ‹ › and a Save pill. A saved pin keeps a small check in the top-right corner even when you aren't hovering.
- **Motion:** a 700ms crossfade between pins, like the iOS widget, with no Ken Burns pan. The edit face flips the tile over (450ms rotateY), echoing iOS's "Edit Widget". Hover chrome fades in 160ms.
- **Live feed:** Pinterest's own page in an ink tile, inset 6px like a photo in a mat. A native view can only round all four corners alike, and the mat makes that read as part of the frame. A 36px ink bar on top holds back, play/pause auto-scroll, refresh and switch-to-frame, and is the drag handle. The bottom edge is a deeper 16px strip holding a resize grip, like a mat's weighted bottom. Zoom follows the width so the page shows 540 CSS px (two columns), up to 1.5×; wider than that, Pinterest adds columns. Feed presets are taller (small 300×460, medium 360×560, large 440×680, extra large 540×840) because it scrolls. Resizing by the grip overrides them until you pick a preset again.
- **Your home feed:** shown in the same frame as boards, so a recommendation gets the same crossfade, shape and Save as any pin. An earlier version restyled Pinterest's visible page down to one enlarged pin. It was replaced because Pinterest kept re-laying the page out underneath it. Now Pinterest's home page loads signed in, in an offscreen window that's never shown (offscreen because a plain hidden window stops running layout, and the grid only loads more when its layout runs). The frame reads each listed pin's link, title (the link's label, minus " pin page") and thumbnail, at 736px. It skips one-tap ads, which link straight to the advertiser. The page scrolls only when the frame is within 5 pins of the end, and paints only while being read. Pinterest keeps about 80 pins in the page and drops older ones, so pins are read screen by screen and remembered by id. Each batch is shuffled, because the feed runs in clusters of lookalikes. Leaving the home feed closes the page; coming back loads it fresh, which also picks up a new sign-in. Video pins show their still.
- **Curate:** filtering, not ranking: a pin either shows or is passed over in the flip, so the deck order and crossfade stay as they are. Hidden ids, muted words, skip-saved and shape live in settings.json. Muted words match whole words plus plurals ("cat" mutes "Cats", not "Category") against the title, which is all a pin carries; untitled pins always pass. Shape is checked after the image decodes, with a 0.9–1.1 band counted as square so square pins pass both filters. The hide button is a round hairline button top-left, opposite the saved check, shown on hover only. When Curate empties the home feed's batch, the frame fetches up to three more screens before saying so.
- **Remembered:** the corner check that tells you you've already kept this one.
