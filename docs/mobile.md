# iPhone

The CRM is built to work on an iPhone 17 in Safari and as a Home Screen web app. It is server-rendered HTML and CSS only: there is no client script and no native app.

## What works on the phone

- **Layout.** The page fills the screen edge to edge (`viewport-fit=cover`), and padding from `env(safe-area-inset-*)` keeps the top bar, the sidebar, the page bottom and the demo strip clear of the Dynamic Island, the rounded corners and the home indicator, in portrait and landscape. Zoom is never disabled.
- **Bottom tab bar** (screens under 560px wide, a `nav` labelled "Quick"): Today (with the overdue task count), Deals, Contacts, Scan card and More. The current tab has `aria-current="page"`. More is the label of the same checkbox as the top Menu button; it opens the full menu as a sheet above the bar, and "Close menu" closes it. Wider screens show the sidebar and no bar.
- **Lists.** On screens under 900px wide, every table built by the `table()` helper becomes a stack of cards. The first cell is the title, and every other cell shows its column heading, taken from the `data-label` the helper writes on each cell. Cells with a spanning `colspan` row are left as a table. The two hand-written tables in `sequences.ts` stay tables and scroll inside their card.
- **Boards.** The pipeline board scrolls sideways inside its own area, one stage column at a time (`scroll-snap-type: x mandatory`), each column almost the screen wide.
- **Forms.** One column, full-width inputs, and the primary button first and full width. Every input, select and textarea is 16px on touch screens, so Safari does not zoom on focus. Fields carry `type`, `inputmode` and `autocomplete` by name (`src/http/pages/field-hints.ts`): email, tel, url, decimal for dollars and rates, numeric for counts, and the name, organization, address and ZIP AutoFill hints. Dates use `type="date"`.
- **Business cards.** Scan a business card shows a large "Take a photo of the card" button (a file input with `capture="environment"`, styled through its label) and one line on Live Text. Phone numbers and email addresses on contacts and companies are `tel:` and `mailto:` links.
- **Touch.** Buttons, menu items, tabs, list links and the folded "Log a call" style summaries are at least 44px tall; pressed controls dim (`:active`). Nothing is revealed by hover alone.
- **Dark mode** follows the phone. Safari's bar takes the `theme-color` for light or dark.

## Add to Home Screen

1. Open the CRM in Safari and sign in.
2. Tap Share, then Add to Home Screen, and tap Add. The name is "CRM".
3. Open it from the Home Screen: it runs full screen, with the status bar in the `default` style.

## Files

- `GET /manifest.webmanifest` (`application/manifest+json`, cached an hour): name, `display: standalone`, `start_url: /`, 192 and 512 icons and a maskable 512 icon.
- `GET /apple-touch-icon.png` (180px) and `GET /icons/:file`: the four PNGs in `src/http/static/icons/`, cached a day. These routes and the manifest are public; nothing else is.
- `node src/ops/make-icons.ts` redraws the icons with a small PNG writer (no image library).
- Styles: `src/http/static/stack.css` (the card layout for tables) and `phone.css` (safe areas, tab bar, touch sizes), served after the other parts.

## Limits

- The manifest has one `theme_color` and `background_color` (the light ones); a person's explicit Light or Dark choice in the account menu does not change the `theme-color` tag, which follows the phone's setting.
- The menu sheet cannot lock the page behind it from scrolling, because there is no script.
- Filter forms (Deals) show all their fields, one per row.
