# iPhone

The CRM is built to work on an iPhone 17 in Safari and as a Home Screen web app. It is server-rendered HTML and CSS only: there is no client script and no native app.

## What works on the phone

- **Layout.** The page fills the screen edge to edge (`viewport-fit=cover`), and padding from `env(safe-area-inset-*)` keeps the top bar, the sidebar (padded by the strip's height on desktop), the page bottom and the demo strip clear of the Dynamic Island, the rounded corners and the home indicator, in portrait and landscape. Zoom is never disabled.
- **Bottom tab bar** (screens under 560px wide, a `nav` labelled "Quick"): Today (with the overdue task count), Deals, Contacts (Tasks too for analysts), a "+" New tab and More. "+" opens the New menu as a sheet above the bar, Business card first, then the other New items (`src/http/tab-bar.ts`); analysts have no New tab. The current tab has `aria-current="page"`. More is the label of the same checkbox as the top Menu button; it opens the full menu as a sheet above the bar, and "Close menu" closes it. For managers and admins the menu lists Insights first, below the Close link (`data-phone-first`). Wider screens show no bar: from 560 to 791px the sidebar is a compact navy bar with a Menu button that opens the links below it, and from 792px it sits beside the page.
- **Lists.** On screens under 900px wide, every table built by the `table()` helper becomes a stack of cards. The first cell is the title, and every other cell shows its column heading, taken from the `data-label` the helper writes on each cell. Cells with a spanning `colspan` row are left as a table. The sequence tables use the same helper, so they stack too.
- **Two-line rows.** Tables given the `phone-rows` class (`src/http/static/phone-rows.css`) show each row on two lines instead of a card: line one holds the `r-title` cell and the `r-end` figure, line two the `r-sub` cells joined by " · " (an `r-strong` one in bold) and the `r-act` control at the right. Other cells are hidden on the phone. Tasks (an unowned task shows "Unassigned" on line two), record task lists, Contacts, My pipeline, Key dates, a company's people, deals, loans and loan dates, the share of basket grid, the Concentration and Cross-sell gaps reports and the Conversion report's lost-to-lender section use them. A report section opts in with `phone` (a class per column) in `src/reports/table.ts`.
- **Folds on record pages.** On a phone a company page folds Details, Total exposure (its summary line carries the total), Relationship team, Manage company, the share of basket, memberships, Book of business (Tableau), referrals, prospect lists and This week's changes on My pipeline, and Settings, Call report templates folds each template to its name; on desktop they stay open.
- **Fade edge.** Record action bars, section links and the Tasks and view tabs that scroll sideways fade at the right edge.
- **Today task rows** are three short lines at most: the title on one line, then due date, Done and Snooze.
- **Prospect lists.** Each row's actions sit in an "Actions" disclosure, so the list never scrolls sideways.
- **Record headers** name the owner ("Owner: …") on deals and contacts beside the contact methods.
- **Boards.** The pipeline board scrolls sideways inside its own area, one stage column at a time (`scroll-snap-type: x mandatory`), each column almost the screen wide; every control on the board is at least 32px high.
- **Forms.** One column, full-width inputs, and the primary button first and full width. Every input, select and textarea is 16px on touch screens, so Safari does not zoom on focus. Fields carry `type`, `inputmode` and `autocomplete` by name (`src/http/pages/field-hints.ts`): email, tel, url, decimal for dollars and rates, numeric for counts, and the name, organization, address and ZIP AutoFill hints. Dates use `type="date"`.
- **Top bar.** One row under 560px: a brand mark (icon only), the search box (placeholder "Search companies, contacts, deals, loans, member or loan numbers", cut short with an ellipsis), New and the account menu. The Menu button and brand name stay in the page for screen readers and keyboard users, hidden visually; More in the tab bar opens the same menu, and the tab bar shows a focus ring when the menu checkbox has keyboard focus.
- **Filters.** Every list's filter form (`form.filters` inside `listCard`, plus Boards) is wrapped by `foldFilters` in `src/http/pages/layout-widgets.ts` in a `<details class="filter-fold">`. Under 560px the summary reads "Filters" or "Filters · 2 on" (the number of non-empty query parameters other than tab, page, add and remember) and opens in place. On wider screens the summary is hidden and `::details-content` keeps the form visible, so it looks as before.
- **Business cards.** "+" then Business card opens Add a business card, with a full-width, 56px "Add a card" button ("Scan card" when text reading is on) (a file input with `capture="environment"`, styled through its label), then a short "Or paste the card's text" box and a one-line hint about Live Text and Lens. The review page shows the person and company first and folds the rest, then "Try a sample card" (demo only), the company and the event. Phone numbers and email addresses on contacts and companies are `tel:` and `mailto:` links.
- **Meeting prep.** `/companies/:id/prep` is one column of cards in reading order (talking points first), reached from the Prep link on Today. Its tables stack like the others, and it prints on one or two pages. See `docs/insights.md`.
- **Today and records.** Up to 640px Today is ordered next meeting, Overdue, Due today, Stuck, then the rest, with Upcoming and Key dates folded (see `docs/tasks.md`). The two-column tiles list overdue and due-today first and the goal tiles after the task lists; record pages hide the icon and empty summary rows and show the summary in two columns.
- **Lists.** Below 900px wide the checkbox column, its All link and the folded bulk actions are hidden: bulk work needs a wide screen. The Columns chooser and view tabs stay.
- **Touch.** Buttons, menu items, tabs, list links and the folded "Log a call" style summaries are at least 44px tall; table checkboxes have a 44px tap area; pressed controls dim (`:active`). Nothing is revealed by hover alone.
- **Dark mode** follows the phone. Safari's bar takes the `theme-color` for light or dark; when a person picks Light or Dark in the account menu, the page carries one `theme-color` tag for that choice.

## Add to Home Screen

1. Open the CRM in Safari and sign in.
2. Tap Share, then Add to Home Screen, and tap Add. The name is "CRM".
3. Open it from the Home Screen: it runs full screen, with the status bar in the `default` style.

## Files

- `GET /manifest.webmanifest` (`application/manifest+json`, cached an hour): name, `display: standalone`, `start_url: /`, 192 and 512 icons and a maskable 512 icon.
- `GET /apple-touch-icon.png` (180px) and `GET /icons/:file`: the four PNGs in `src/http/static/icons/`, cached a day. These routes and the manifest are public; nothing else is.
- `node src/ops/make-icons.ts` redraws the icons with a small PNG writer (no image library).
- Styles: `src/http/static/stack.css` (the card layout for tables) and `phone.css` (safe areas, tab bar, touch sizes), served after the other parts. Colours come from `tokens.css`; the look is in `theme.css` and `theme-pages.css` (see "Look and theme" in `docs/foundation.md`).

## Limits

- The manifest has one `theme_color` and `background_color` (the light ones); it does not follow the in-app theme choice.
- The menu sheet cannot lock the page behind it from scrolling, because there is no script.

On a phone the Tasks tabs are one row that scrolls sideways, a deal is two lines (name and stage; amount, close date and next task), and lists page at 25 rows instead of 50.
