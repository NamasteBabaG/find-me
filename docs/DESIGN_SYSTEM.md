# Design system — "Playful Premium" (v2)

Lives at `/design-system`. Tokens: `src/styles/tokens.css`. Primitives: `src/styles/ui.css` (prefix `fm-`), `src/ui/*`. Landing/site: `src/app/site.css`. Game: `src/game/game.css`.

v1 ("cream paper + Fredoka + hard 4px shadows") was rejected as dated. v2 aims at 2030, not 1990: big geometric type, saturated colour slabs, soft layered depth, motion with intent.

## Principles

1. **Two audiences, one system.** Parents buy (clean, confident, premium). Kids play (big, bright, immediate). The game scopes its own display font (`--font-kid`) and never shows marketing.
2. **8px grid.** Every spacing, height, radius and line-height is a multiple of 8. `--space-0-5` (4px) only for icon/text nudges.
3. **Tokens only.** No magic numbers in component CSS. A new colour is a new token.
4. **Colour as structure.** Sections are full-width rounded "sheets" (`fm-sheet--night/sun/lavender/aqua/coral/lime`, radius 48) instead of borders and dividers. The site stays colourful on purpose (Guy, 2026-11-16: a neutral pass was "sad" and was reverted); what keeps it from being noise is the colour grammar below: every colour has a job and repeats it the same way everywhere.
5. **Depth is soft.** Layered shadows (`--shadow-1..3`), a fine edge on primary buttons (`--btn-sun-depth`), and sticker outlines for the child's portrait.
6. **Motion with intent.** Scroll reveal (`.rv`), floating stickers, marquee, peeking demo child, 150/300/600/1200ms durations, `--ease-pop` for playful, `--ease-out` for UI. `prefers-reduced-motion` respected everywhere.
7. **The kid never fails.** No red X, no hearts, no "try again". Wrong tap = ripple + pop.

## Tokens

| Group      | Values                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| Spacing    | 8 · 16 · 24 · 32 · 40 · 48 · 64 · 80 · 96 · 128 · 160 (`--space-1 … --space-20`)                          |
| Radii      | 8 · 16 · 24 · 32 · 48 · pill                                                                              |
| Layout     | `--container` 1440 · `--container-narrow` 720 · `--container-text` 880 · `--gutter` 24/48                 |
| Touch      | `--touch-min` 48 (adult) · `--touch-kid` 64 (child) · `--control-h` 56                                   |
| Ground/ink | `--paper #FBF8F2` · `--ink #17162B` · `--ink-2/3/4` · `--night #14173A`                                   |
| Brand      | `--sun #FFC53D` (CTA) · `--coral #FF6B6B` · `--aqua #2ED3C3` · `--sea #2FA4D6` · `--lime #B8F26B` · `--lavender #C4B5FD` · `--berry` · `--grape` · `--leaf` |
| Gradients  | `--grad-sun` · `--grad-coral` · `--grad-aqua` · `--grad-lavender` · `--grad-night` · `--grad-rainbow`     |
| Type       | Rubik 400–900 for the site (`--font-display` = `--font-body`); Fredoka for kid UI (`--font-kid`). Scale 12/16 · 14/24 · 16/24 · 20/32 · 24/32 · 32/40 · 40/48 · 48/56 · 64/72 · 88/96 (`--fs-50 … --fs-900`), stepped down at 960px and 600px. |
| Motion     | `--ease-pop` · `--ease-out` · `--ease-in-out` · `--dur-1..4` (150/300/600/1200ms)                          |
| Lit screen | `--lit-art` (the lift a display gives matte art) · `--lit-glass` (the sheen on the glass) · `--lit-bloom` (the light a screen throws on the page) |

## Primitives

`fm-btn` (+ `--secondary --night --white --coral --sea --ghost --danger`, sizes `--sm --lg --xl --kid`) · `fm-stretch` (a link that is its whole card) · `fm-pill` · `fm-sticker-badge` · `fm-card` · `fm-sheet` · `fm-badge` · `fm-input` · `fm-stepper` · `fm-notice` · `fm-table` · `fm-sticker` · `fm-lang` (language switcher) · `.rv` (reveal).

React: `Button`, `LinkButton` (`src/ui/Button.tsx`), `SiteHeader`, `SiteFooter` (`src/ui/Shell.tsx`, server), `Stepper`, `Notice` (`src/ui/primitives.tsx`, client-safe).

## Landing anatomy

Hero (the live demo child being found on alternating phone/tablet frames — a laptop was dropped as a repeat of the tablet (Guy); a frameless board card on mobile, with world chips along its bottom) → photo-to-character proof (`#transform`, **three visual steps**) → full-bleed live demo (`#demo`, one mission) → how it works (`#how`, four purchase steps) → what's inside → worlds → gifting → pricing → trust → FAQ → final CTA. The three visual steps and the four purchase steps are separate sections: only the visual sequence precedes the demo.

Hero assets are public marketing copies built by `scripts/refresh-hero-found.ts --apply` from `buildDemoConfig` and the shared `targetGeometry` contract. `content/home/hero-found.json` binds the current demo identity, board, effective foreground, geometry and shipped crop hashes. No customer images or paid generation are involved. The star destination is remeasured on resize and language changes; reduced motion shows a static find and a non-wrapping world strip.

The hero HUD is a readable preview, not a miniaturised copy of every game control: one horizontal row contains a contained portrait, a name/five-stars stack, and the hint. No hide-count or find-three helper sentence appears in the HUD. Everything inside a screen is sized by `--ui` on `.hero4__screen` (phone 0.8, tablet 0.62, mobile card 0.85 of the 56px-portrait / 16px-text design values) — the tablet's HUD is a small corner of its screen, the phone's fills its top; at full size the HUD inside a small screen read as a poster (Guy). The design values are 16px edge insets and padding with 8px row gaps so the full portrait and all stars fit on narrow screens; on the narrow phone the tool rail flows below the HUD instead of overlapping it. The mobile card is 2:3 (one shared ratio for sizing and target geometry), with tools along its bottom, so neither the HUD nor the tools cross the child's celebration on a 320px screen. The 704px design stage clears the tilted phone; there is no device-label row under it (tabs there were noise, Guy). The tablet is 3:2 like the board and spans the stage's full 704px design width; the stage takes the wider grid column (5fr/7fr) and may grow to 1.06× design size on a wide column — the largest the tablet can be without leaving the column (Guy). Every screen shows the board at its full height: the whole board on the tablet, a full-height column cut to the screen's own aspect on the phone (288:616) and the card (2:3) — as much of the map as possible, nothing cropped or letterboxed (Guy). The actual player uses the same face/name-stars/hint row, keeping the name visible when quiet; only requested hint details fold below it. Unlocking and scoring rules are unchanged.

The live search card is separately compact: 48px contained portrait on desktop, 40px on mobile, 14px title, 16px star slots with solid visible outlines, 4px vertical / 8px horizontal padding, and a hint button at the child's 64px floor: a live board raises `--touch-min` to `--touch-kid` (`.scene` in `game.css`), so the hint and Continue are drawn at 64px and the normal one-line-name card is 72px tall (measured at 390px and 1440px on 2026-10-05; it was 56px with the earlier 48px hint); a long name wraps without clipping. Its width is capped at 256px, and at 400px from 900px wide (at 256px a desktop title broke into three lines), with space reserved for the tool rail; the title's lines are balanced. No unlock, score or hint behaviour changes.

## The game

- The ordinary/replay completion popup shows the homepage's destination
  illustration and the place name beneath it, without adventure prose or a
  tiny postcard. Actual passport memories keep their pictures. Popup action
  skins draw at 48px inside 64px child touch boxes; the transparent edges are
  interactive, with the same press and focus feedback.
- Target size comes from the pinned placement/age contract. Do not copy the old 4% / 3% / 2.5% heuristic to new boards; recognition and coherent scale must be checked at playable zoom. Child interaction targets use the shared geometry and touch policy.
- Feedback 300–800ms; world-specific particles; speech bubbles in screen space, Fredoka 20/32.
- Search HUD: contained face, name/stars stack and hint in one compact row. Map, zoom, reset and sound remain on the separate tool rail. No find-three helper sentence or world-wide counter inside the board.
- Portrait phones: scene covers height, drag to explore. Phones held sideways get a gentle upright tip; portrait phones and tablets in either orientation hear none (`useTurnTip`). Nothing blocks play.
- **Gold stars** (`--gold*` tokens, `--grad-gold`, `--shadow-glow-gold`): one per distinct hiding spot. Current v10–v12 collections have three per board, twenty-seven per nine-board world. Historical v7–v9 find-any games retain their five-target or saved partial-release contract; legacy games retain their authored three. Finding three unlocks the next board; finding all delivered targets completes it. Never hardcode forty-five: sum the actual published targets. Progress is saved immediately and never charged for hints; the visual star lands after its flight (`StarFlight` → `StarTray`) without briefly disappearing. World totals belong on the map, hub and adventure bag, not inside the board. Rules: `src/domain/game/progress.ts` and `src/domain/game/mission.ts`.

## The collection: stickers on the board and in the bag (`Collection.tsx`, `Album.tsx`, `collection.css`)

A discovery is a **sticker**: a round window onto the board's own pixels (`AlbumCrop`), ghosted (grayscale, half opacity, dashed rim) until it is found, then full colour with the white sticker rim and a gold ring; it pops once with a ring of light (`sticker--fresh`) and never re-celebrates on mount. Rarity is a small word on the sticker's lower edge (Common / Rare / Epic, `--sea` and `--berry` families), never a shop tag. On a wide screen (>= 900px and 560px tall) the six stickers stay in view in a glass strip at the bottom inline-start corner with a tally; on a phone they fold into one round button with a progress ring and a count badge that opens a short sheet (3x2 grid, one line of words, read-aloud). Tapping a missing sticker means "looking for it": a small card with the picture, the name, a `--sun` hint button (words, then a marked area, then the exact spot), read-aloud and a way out; it never collects. A sticker just found flies from the tap into its slot on the star's own arc (`fm-fly`, `fm-fly-arc`), the slot lights only when it lands, the tally bumps; a repeat tap wiggles the sticker instead of a second card. A complete board turns the strip gold. First sight is one small dark pill, gone on its own. Hit-testing stays in `SceneViewport`; the strip is presentation and guidance. The player clamps panning to the board's edge (`useViewport` defaults to `panPadding: 0`) and uses the current measured viewport for fitting and hit coordinates.

The bag shows one sticker page per place: name, stars and a tally chip (gold when complete); the postcard, or a dashed frame saying how many hiding spots it still needs, beside the six stickers with their names and a short story (found) or hint (missing); a "back to the board" button while something is missing. Three finds open the next place and the postcard needs every hiding spot: said at the choice moment and in the album, never as a fixed line in the search HUD. Tokens and the 8px grid throughout; at <= 720px the page is one column and the stickers sit three across.

## Photo → character section (`src/app/home/Transformation.tsx`)

Sits immediately after the hero, before the live demo. Three cards: the prepared public example photo, its illustrated character, and the character hidden in a world crop. The shared source is `content/demo/transformation.ts`; its current patch agrees with the live demo. Do not replace public marketing examples with a customer's private photo.

## Motion and feedback rules (polish pass, 2026-09-15)

- **Every tap answers.** A control a child presses scales down on `:active` (board buttons `.9`, map dots `.92`, stickers hover `1.06`). A place still ahead answers in a small dark pill (`.wmap__teaser`), never in silence.
- **Lift is one of two sizes.** Cards lift `-4px` on hover with `--shadow-2` (library, features, selectable cards); buttons lift `-2px` with their glow. Steps, worlds and plans keep `-6px` as the marketing exception.
- **Arrivals fade up, choices pop.** Notices, retry cards, create steps, FAQ answers and passport cards arrive with `fm-fade-up` (staggered `60ms` per card, capped at the sixth); a selection mark, a dialog and the cropper pop in with `fm-pop-in` on `--ease-pop`.
- **Loading never reflows.** A busy button keeps its width: the label goes invisible under a centred spinner (`.fm-btn__label`, `aria-busy`). A disabled button explains itself with `cursor: not-allowed` and no lift; only a disabled link loses pointer events.
- **Notes float, they do not push.** The turn tip is one dark pill over the board, above the collection button, gone on its own after seven seconds. Phones play upright (Guy, 2026-10-05): a phone held sideways is told to stand it up; a phone upright, and a tablet held either way, hear nothing (`src/game/engine/useTurnTip.ts`). Nothing in the game reflows the board to say something.
- **Irreversible asks in our own dialog.** `ConfirmDialog` (`src/ui/ConfirmDialog.tsx`) is a native `<dialog>` dressed as `.fm-dialog`: title, one sentence, cancel and the destructive action; the form submits only after it, once.
- **Phones keep the floors.** Every control a child presses reaches `--touch-kid` (64px) at every width. This includes board tools, hints, Continue, the round strip, the next-place toast, and each map medal. Outside the child's screens `--touch-min` (48px) is the adult floor. The map, the bag, the finish card and the tip respect `env(safe-area-inset-*)`.
- **Reduced motion is honoured everywhere.** Every loop added here (gift float and glow, breathing map dot, marching road, marketing Ken Burns and nudges) and every entrance is switched off under `prefers-reduced-motion`.

## Consistency rules (design pass, 2026-09-15)

- **One speech bubble.** Wherever the child speaks (the hero screen, the photo-to-character card, the board, the gift cover, the map marker) it is the same bubble: white, a 3px `--ink` rim, Fredoka (`--font-kid`), `--radius-2`, a centred tail drawn with **physical** `border-right` + `border-bottom` (a logical border turned the RTL tail sideways). It pops in on `--ease-pop` and leaves on its own. The child says hello from the cover sticker (`gift.hello`) and "we're here" from the marker when it lands (`map.arrived`).
- **Colour lives in the chip, not the slab.** Inside a paper section, cards are white with `--shadow-1`; the tint goes on one rotated icon chip per card (`.step__icon`, `.feature__icon`, `--*-soft` fills) that turns the other way on hover. Full-colour slabs are reserved for the section sheets (`fm-sheet--*`, the demo, the final call). Six pastel cards in a row read as a sweet shop.
- **No hard shadows, no ink borders on controls.** Every control, including the worlds' arrows, is the button system: soft `--shadow-1`, lift `-2px` with its glow on hover, `scale(.96)` on press. `0 4px 0 var(--ink)` belongs to v1 and is gone.
- **A card that is a link stretches its button, and the card answers.** `fm-stretch` on the card's main link spreads its hit area over the card (`position: relative` on the card; the card's other controls sit above with `position: relative` and a `z-index`). The link itself never lifts, scales or filters, and the global press feedback leaves it out: any of those makes the link the frame of its own cover, the cover shrinks to the button mid-press and the tap lands on the card. The card lifts on hover and dims a little on press instead (the child page's adventure card, Guy 2026-10-05).
- **Tokens only, still.** The hero eyebrow was the last hard-coded colour on the site; it is now the same translucent chip as the world names under the stage.
- **The title's last mark moves.** The hero lifts its closing `?` or `!` (`.hero4__q`), whichever the language ends with.
- **A page that hid** (`not-found`) wears the site header and footer, a centred button and a peeking mark; it is a page of the product, not a bare error.

## The wizard (create flow, polish 2026-09-15)

- **Steps have names.** `Stepper` (`src/ui/primitives.tsx`, `.fm-steps`) is a numbered dot and a label per step joined by a line: the ones behind are ticked on `--sun-soft`, the current one is lit `--sun` with a soft ring, the ones ahead are white with a `--line` rim. On a phone the labels fold away and one line under the dots says "Step 2 of 5 · Photo" (`count` prop, `common.stepOf`). Five anonymous dots said only "there are steps".
- **Form controls wear the product, not the browser.** A `<select>` sits inside `.fm-select`: the browser arrow is drawn away and the product's chevron (a mask, `--ink-2`) sits at the end of the field. A range input (`.cropper__zoom`) is a `--paper-3` track with a white thumb ringed in `--sea`, a small face and a big one at its ends. An invalid field (`aria-invalid`) shows a `--danger` rim with a `--coral-soft` ring.
- **A long note runs under the row.** The age note spans both columns (`.create__child-note`) instead of stacking four lines under a narrow select; the select is one size down (`--fs-400`) so its placeholder fits.
- **The consent travels with the button it unlocks.** On the crop step the checkbox and the two buttons are one panel (`.create__actions--panel`), never sticky: stuck to a phone's bottom it covered the crop circle.
- **The package step draws the choice the way the pricing section does**: a big number with the word small beside it (`.package__n`), the meta small, and a pill that says what a tap does and turns `--sun` once chosen (`.package__cta`, lined up along the bottom of the row). A world that can no longer be added (`.pick:disabled`) steps back at 55%.
- **Cards are as tall as their words.** The checkout grid aligns to the start; the summary no longer stretches to the pay card's height.
- **The dropzone's camera** sits in the same tilted `--sun-soft` chip the steps use and straightens on hover or drag-over.

### The wizard, second pass (2026-09-15)

- **A field is an answer, not a headline.** The name and age are `--fs-300` at weight 600, start-aligned, in a `--control-h` box. At `fm-input--lg` (32px, centred, weight 800) the example name read as the page's title and "Choose age" was cut in half.
- **The way on is in the middle.** `.create__actions` is a centred column: the primary action, with the way back quiet underneath it. It used to sit in a corner of the card, and the step count was printed there as well as on the stepper.
- **Every control on the photo step is ours.** The crop circle wears the white sticker rim on `--sun-soft` with a dashed guide inside; the zoom is a paper track with a sun thumb between a small and a large face; the consent tick is a sun-filled rounded box (`.uploader__tick`) — the browser's blue square was the one thing on the screen that belonged to somebody else.
- **The crop opens on the face.** `FaceDetector` where a browser has one; otherwise the crop opens a little above centre (42%), which is where a portrait puts a head. It is a starting point, never a lock: drag, arrows and zoom still decide.
- **Do not prefetch guarded future steps before saving their prerequisites.** A prefetched redirect can describe an earlier draft. Photo uploads finish with a document GET after successful storage; saved-photo continuation uses the supplied next route. Server-action steps keep their post-save redirects, without speculative future-step prefetching.
- **The worlds step is a confirmation.** The worlds are a ladder (`outOfOrderWorlds`), so the only selection the server accepts is the first `want` of them: the step shows what the package includes and marks the rest "opens with a bigger package", with the package step one tap away. It used to offer a choice it could not deliver.
- **A shelf is read at a glance.** A library card is a cover with the child lit in the tone of its state (`--sun-soft` ready, `--sea-soft` being made, `--paper-3` unfinished), a state pill with a dot on the corner, and one clear action. Every lifecycle status has parent-facing copy; a raw `PACKAGE_SELECTED` used to be printed as-is.
- **The child's tools are buttons on a painting.** `.scene__btn` is a white glass circle with a white rim and an ink glyph, lit gold under a finger and squashed to `.88` on press; the icons are one chunky stroke family (map, magnifiers, frame, speaker), not a video player's hairlines.
- **The map adapts to its frame.** The place medals follow three rows on upright maps and one trail on wide maps. The label and emblem identify the destination in the shared primary button below the trail.

## Reachable without a finger (audit A06/A07, 2026-09-15)

- **The footer is two columns on a phone.** The brand spans both; links are 48px rows with no gap. One column of fifteen 56px rows was longer than most pages it closed.
- **The account is always in the header.** The library link is never hidden: the words on a wide header, the mark alone (`.fm-header__account-icon`, a stroke glyph in the toolbar's language) below 860px, with its name on the link so it is never lost. Every header control is `--touch-min` (48px) on a phone — the adult floor, which the 40px `--sm` row was under.
- **The home header takes the page's colour** (Guy, 2026-12-27). At the top it has no ground: the page climbs under it by `--header-h`. Once the page moves it is glass in the tone of the section behind it (`data-header-tone` on each landing section and the footer, read by `src/ui/HeaderTone.tsx`), with white words over the deep tones. A new landing section names its tone. Navigation, language and account are plain words; the sun "create" button is the only drawn button.
- **The board can be searched with a keyboard.** The picture is focusable (`tabIndex=0`, `role="application"`, instructions on `aria-describedby`), and the arrows walk a gold crosshair (`.scene__cursor`) over it: 24px on screen per press, 96px with Shift, so the pace is the same at any zoom. Enter looks where it stands, through the same hit-testing a tap uses; Escape and blur put it away; the camera follows the crosshair to the edge of the view. Hiding spots are never tab stops — a list of them would hand over the answer.

## A screen that is on (2026-09-15)

- **The boards are painted matte, and a matte picture on a screen reads flat.** Three tokens fix it and are always used together: `--lit-art` lifts the art, `--lit-glass` is the sheen on the glass, `--lit-bloom` is the light the panel throws on the page. Measured on the live page: the hero's tablet gains 9.0% luminance and 14.3% saturation, the demo board 5.4% and 21.4%, with **no new blown highlights** (0.56% → 0.57% and 0.13% → 0.13%).
- **The lift goes on the window, never on the picture inside it.** `.viewport` carries `--lit-art`, so sky, board, foreground and every child on the board are lifted by the same amount in one pass — a child painted into a world can never separate from it by being brighter. It also bounds the cost to the size of the screen instead of the size of the board: measured free at 390×844, and one or two dropped frames across a whole drag at 1440×900. Re-measured on 6 October 2026 with a 4× CPU slowdown (1366×1024@2 and 390×844@3) against the same lift on every piece of art inside the stage: once warm, no difference in frames; the art version cost about four times the raster time in software compositing. An earlier reading that the window filter cost two thirds of the frames was a warm-up artifact of whichever variant ran first. Safari still has to be measured on a device (`docs/CLAUDE_WEAK_DEVICE_PERFORMANCE_20261006.md`).
- **One board is one picture everywhere it is shown.** The same lift is on the hero's device screens, the worlds on the home page, the transformation crop, the wizard's world cards, the hub's islands, the map's stops, the bag's covers and the album's postcards. A punchy board inside a tablet above a dull one on the card below it reads as two different places.
- **Two things are deliberately left alone.** A parent's uploaded photograph is theirs and is never graded. "Coming soon" and locked worlds keep their own filters, because grey there is a state and not a colour.
- **A glare never goes over a surface a child plays on.** The hero's devices get the glass sheen; the demo frame does not, because a sheen on a corner of a search game hides what is under it. There the panel is sold by the art's own lift and a white bloom around the frame.

## The discovery tray (2026-09-16)

- **One shape, on every screen.** A round button in the bottom-right corner of the board, and a tray of the board's discoveries that grows out of it. The six also used to lie in a row along the bottom edge of a wide screen behind a fold chevron — the same collection as two different objects, and a row of discs laid across the picture a child is searching.
- **The corner is physical, not logical.** The button is bottom-right in Hebrew and in English alike, because it is a place on the board and not a place in a sentence, and the mission card already owns the top right. `align-items` follows the writing direction, so an `align-items: flex-end` column pushed the button 296px inward in Hebrew the moment the tray opened; the alignment is flipped explicitly under `[dir="rtl"]`.
- **The button never moves when the tray opens.** `column-reverse` keeps it flush in the corner with everything else stacked above it, and the tray's `transform-origin` is that same corner, so it grows out of the button and folds back into it.
- **Found is an addition, never a colour taken away.** Every sticker carries its board pixels in full colour whether or not it has been found, so a child can recognise what they are hunting. What "found" adds is a green ring and a green tick on the rim — `--leaf` and `--leaf-deep`, the only place green is used for "done"; gold stays with the stars. Five grey discs told a child nothing about what to look for.
- **The tray introduces itself once.** It holds itself open for two seconds when the board opens, then folds into its button. That peek is decoration: `inert` and `aria-hidden`, it takes no focus, it is not a dialog, it never runs behind the curtain or on a finished board or for a reader who asked for less motion. A tap during it takes the tray over rather than dismissing it.
- **Picking is not dismissing.** Choosing a sticker hands straight over to the hint card that takes the same place; the fold-away animation is for "I am done here" — the button, the ×, Escape, the peek.

## Icons, not emoji; always a way out (2026-11-16)

- **No emoji anywhere a visitor or a child looks** (Guy: emoji read childish and cheap, and every phone draws them differently). Pictures are `Icon` (`src/ui/Icon.tsx`): one rounded stroke family on a 24px grid, drawn in the text's colour at `1em`, so a chip that held an emoji at `--fs-600` now holds the icon at the same size. The board's own tools keep the chunkier `ToolIcon`. The logo is `LogoEyes` (two drawn eyes) on the sun tile. A place that held an emoji gets an icon; an emoji that only decorated a sentence is simply gone. Since the professional pass below, ✓ ➜ ✦ + ‹ › are drawn too (see there); × stays a plain × by Guy's rule. World JSON still carries emoji for older saved games; `worldIconName(slug)` draws the world instead.
- **No eyebrow pills above section headings.** The heading says it; the hero keeps its one fact line. Visible copy does not lean on dashes: a colon, a comma or a full stop.
- **The owner always has a way out that is not hidden.** The map and the hub carry `GameExit` first in their bar for the signed-in owner (and private review pages): a white 64px house, its word beside it from 721px, to the child's parents' area. A recipient of a shared link stays inside the game by design (`docs/passport/CODEX_GUEST_ISOLATION_20260917.md`); the board's map button is their way back. The landing demo has none. The bag has its "back to the map" at the top as well as the bottom.

## The professional pass (2026-11-16)

Guy kept this world ("Playful Premium") and asked for it to look less AI-made and more professional: one language, better motion, everything exact. The world did not change; its finish did. Replacement worlds were offered and declined; `PRODUCT.md` records that.

- **Ground.** `--paper` is a clean warm white (`#fbfaf7`), no longer cream; `--paper-2/-3` and `--line` follow. The paintings carry the colour, the page does not.
- **Edges before shadows.** Surfaces are edged with a hairline (`--hairline` inside, `--hairline-out` outside a box that keeps a transparent border, like `.fm-card`) and lifted with the three-layer shadows (contact, near, far, all offset downward). No zero-offset coloured halos: `--shadow-glow-sun/-coral` are offset, tight shadows now.
- Text buttons use `--radius-2` corners and a one-pixel hover lift with `--ease-expo`. Primary sun carries `--btn-sun-depth` and night carries `--btn-ink-depth`. Secondary and the language button use one-pixel `--ink-4` rings. Ghost stays in place on hover. Large text uses the same 56px adult control height and the game keeps its 64px touch targets.
- **Links are links.** Header nav links have no pill and no shadow: a hover darkens the word and draws a short `--sun-deep` underline from its start. The header shows the brand word beside the mark (hidden under 420px) and a hairline once it is solid.
- **Icons are drawn, never typed.** Arrows in buttons are `.fm-btn__arrow`, a mask of `--icon-arrow` in the text colour (any glyph left inside is pushed out of sight); list ticks, disclosure pluses and sparkles are `--icon-check`, `--icon-check-on`, `--icon-plus-ink`, `--icon-sparkle` masks or backgrounds; React code uses `Icon` (`check`, `plus`, `arrow`, `chevron`). The worlds carousel turns one chevron per direction.
- **Structure only where it means something.** Landing content that is not pressed is not boxed and does not lift on hover: "What's inside", trust and the gift occasions are ruled lists with a disc for the icon; FAQ is a ruled list whose answer opens smoothly (`::details-content` + `interpolate-size`, instant elsewhere). "How it works" is one road with four numbered stops, because it is a real sequence; the road draws itself once.
- **One rhythm.** Landing sections pad by `--section-y` (128 / 96 / 64px by width); section heads share one size (`--fs-700`, 800, -0.03em) and one lead (`--fs-300`, `--ink-2`), the passport demo included.
- **Motion.** One authored entrance per page: the hero title rises, its words, buttons and facts follow 90ms apart, the devices settle beside them (`--ease-expo`, `--dur-reveal` 900ms, transform only, played once). Nothing in the hero starts at opacity 0: the title, the buttons and the picture are painted in the first frame, so the entrance never holds back the page's largest paint. The hero's loops (devices, the find, the title's mark, its clouds and the world strip) stand still, fully drawn, until `Hero` sets `[data-motion]` 600ms after `load`. Below the hero, `.rv` is a short rise that lands softly; groups stagger 90-140ms. No bouncing entrances on adult pages; `--ease-pop` stays for the child's game (stars, stickers).
- **Browser surfaces.** Selection is sun on ink, the caret is sea, scrollbars are `--ink-4`, accent controls are `--sun-deep`, placeholders `--ink-3`, prices and counts tabular (`.fm-num` or `font-variant-numeric`).
- **Brand.** "איפה אני?" in Hebrew, "Find Me Worlds" in English (`common.brand`), never typed into a component: the passport cover, the friend lobby, the shared passport and the passport finale read it from the dictionary.

## Colour grammar (2026-11-16)

Guy: keep the fun colours, but there must be rules. A neutral version (sun for actions only, everything else paper and ink) was tried the same day and reverted as sad. The colours stay; each one has a job and does it the same way everywhere:

| Colour | Its one job | Where |
| --- | --- | --- |
| `--sun` | The action, and the brand | Primary buttons, the logo tile, the two sun sheets that open and close the landing (the live demo, the final call), an open FAQ disc, progress |
| The tint run: `sun → aqua → lavender → coral` (the `-soft` tints) | A row of icon chips on paper | "How it works" and "What's inside" take the run in this order and start again (`.tint--*` in `site.css`); neighbours never share a tint |
| A sheet's own tint (`lavender`, `aqua`) | One section, one tint | The gift sheet is lavender and its occasion icons are lavender-deep in white discs; the trust sheet is aqua and its icons are aqua-deep in white discs |
| `--leaf` | Included, found, done | Every "included" tick (a leaf disc in a list, the bare leaf tick in running facts and on the dark price card), "found" in the game and the passport, "done" in the family area |
| `--sea` | Interaction state | Selected cards, focus rings, input focus |
| `--night` / `--ink` | The stage | The passport, the first-world price card, the dark secondary button |
| `--gold` | Stars only | What a child collects; never a button |

- **Down the page the sheets take turns**, never two of the same tint in a row: sun (demo) → paper → lavender (gift) → paper (price) → aqua (trust) → paper (FAQ) → sun (final).
- **The paintings are the loudest thing on a screen.** Chrome around a board (frames, HUD, the carousel's buttons) keeps to the product's colours; a world's palette stays inside its picture.
- A new colour on a parent screen needs a job from this table, or it is noise.
- **Links are not a colour** (Guy, 2026-11-17: blue underlined words in a form read as unstyled). A link in running text wears the text's own colour and a soft underline that firms up under the pointer (`base.css`); a step's own small actions ("edit name, age or path", "9 places") are paper chips; anything that matters is a button.

## The wizard, four steps (2026-11-18)

Guy, while making a Detectives book: the photo step should frame the face by itself, the package step should go (a new adventure always starts with one world), the worlds should show icons and never the boards, the summary should be two equal halves with nothing that need not be said, and the test payment page was huge. This supersedes the package-step and worlds-as-confirmation notes in "The wizard" above.

- **Four steps: name and age, photo, world, payment** (`create.steps`). `/create/package` is only a redirect to the worlds step for old links. Choosing a world settles the one-world package (`selectWorlds` → `selectPackage("ONE_WORLD")`, all of its checks, and nothing written for a refused choice).
- **The photo frames itself.** The face is found in the parent's own browser (`face-finder.ts`, MediaPipe BlazeFace; the runtime is copied from `node_modules` by `scripts/vendor-face-detector.mjs`, the 230 KB model is `public/models/`; the CSP allows `'wasm-unsafe-eval'` for it). Nothing leaves the device before the parent confirms. The circle opens at once where a portrait puts a head, then the photo glides to the face (900ms, `--ease-expo`, the step's one moment) and a leaf tick lands on the rim. A small far-away face is found a square at a time and gets a one-line "a closer photo makes a better character". No face: the adjust controls open with "drag the photo so the face is in the circle". The framing rule is `openingFrame` (`src/domain/photo-frame.ts`): 2.5 face widths, centred a third of the way down the face, so the hair is in.
- **One circle, three states.** Pick (a dashed slot and one button, three ticked tips), frame (the photo, "change photo" opening the picker in one tap, "adjust" holding the zoom), saved (the stored photo as the parent framed it, `FramedPhoto`). From 721px the circle and its tools sit beside the notice, the consent and the button.
- **A world is its emblem** (`WorldEmblem`, `src/ui/WorldEmblem.tsx`): an arched window, a back and a front hill, one cloudlet, the sun spark, ink outlines at one weight, tokens only. Journey is a globe and a balloon, the kingdom a castle and a small dragon, time travel an hourglass, a dinosaur and a rocket. The cards are centred however many there are; on a phone they are rows. Only the chosen world (or one under the pointer) moves.
- **The summary is two equal halves.** The order: the child as framed, age and path, "Edit" as a chip; the world's emblem, its name, places and hiding spots; the passport as an included (leaf) line; the total, with "includes VAT" under it. The payment: the email and one line on where the link goes, the one tick with the terms as fine print, the button. The two decisive lines (total, pay) meet at the bottom. The board list, the package name and the "after payment" line are gone.
- **The test payment page is a provider's small card** (`.psp`, 440px): fields at 48px, 16px apart.

## Wizard density (2026-11-17)

Guy: the whole wizard was a bit too big, and some screens scrolled for nothing. Measured on a 1366×768 laptop, every step ran 260-510px past the fold with its button under it. Now the steps keep every field and word and lose the air: a form's margin (`.create.fm-section`), a 32px step title, 24px stepper dots, 24px panel padding, the search levels as compact rows side by side, a crop circle sized by the screen's height (`--crop`), and, from 900px wide, the photo step in two columns (the picture beside its tips, consent and buttons). On short laptops (to 900px tall) a step's button bar stays at the bottom of the screen. Result: name and both photo states fit a laptop and the name step fits a phone without scrolling; the photo step is within about one button's height of the fold on a 390×844 phone. The checkout still scrolls on a phone (summary, legal text and the pay form are all required). The portrait on the creating screen is a square painting: its round frame clips it and the picture sits 1.18× inside, so its painted edges never show.

## Life on the page and in the game (2026-11-16)

Guy: more life (animation, sound, clouds, the page's vibe), never less colour. All of it is transform/opacity only, rastered once, still for reduced motion, and cheap enough for the old iPad (see `docs/CLAUDE_WEAK_DEVICE_PERFORMANCE_20261006.md`).

- **One sky.** The game's little flat-bottomed cloud (`src/ui/cloudlet.ts`) is the site's too: `SkyClouds` drifts three of them behind the hero and across both sun sheets, each on its own slow drift and bob; on a phone they keep to the edges so no heading has a cloud behind it.
- **The brand looks around.** The logo's eyes glance one way, then the other, and blink, on a 6.4s beat (faster under the pointer); the eyes peeking over the final sheet blink too.
- **The cloud curtain has depth.** Three banks a side (far, middle, near) roll in at their own pace and meet; the sky turns white only behind them, so the change of view is never a cut. Opening, they leave near bank first, sunbeams come through the gap, and whatever paper is still in the air is swept off with them (`Clouds.tsx`, `game.css`). No filters on the banks: only transform and opacity move.
- **One party.** Every celebration (a find, a discovery, a star landing, a finished picture, the parcel, the passport stamp) is a `Burst` of one canvas engine, `src/game/engine/party.ts`, loaded on its own and started through `party-launch.ts`. Paper is thrown out of the thing that happened, never dropped from the top of the screen; each find throws more than the one before. The canvas exists only while something is in the air, thins itself out on a slow device, and never runs under reduced motion. Do not add DOM particles beside it: seventy animated pieces cost 210 layers and halved the frame rate.
- **Sound has a room.** Chimes (finds, stars, fanfares, the harp) ring in one shared, darkened short echo; taps, pops and paper stay dry. The curtain is heard: rising air and a harp run up the world's own notes when it parts, falling air when it shuts (`sounds.ts`). Nothing plays before a tap has unlocked sound.

## The passport (2026-09-17)

- **It is a book, and it belongs to this product.** The first build gave the passport its own palette — teal covers, mint grounds, sage type, about forty raw hex values — and the result was a well-made object from a different company. Paper is `--paper`, ink is `--ink`, the cover is `--night` with `--gold` foil, and "found" is `--leaf`: the same green that ticks a discovery in the game's tray, so one mark means one thing everywhere.
- **Character comes from material, not from a private palette.** Dark cloth board with a debossed foil keyline, a page block visible edge-on, paper with a faint tooth, and a real crease down the fold — dark where the paper bends, bright just off it. Two soft gutter washes alone read as a seam; a book has a line.
- **The stamp sinks into the page.** `mix-blend-mode: multiply` lets the paper grain show through the ink, which is the whole difference between a stamp and a badge. It lands the way a hand brings one down: big and askew, pressed past its resting angle, then settled.
- **A keepsake not found yet is a waiting place, never a failure.** Up to six dashed boxes each captioned "not found yet" put six small notices of what the child had not done down one page. It is a shallow well pressed into the paper with a single faint mark instead; the words stay in the markup for a screen reader.
- **The book yields before the page does.** A 510px floor on a 640px-tall phone left about 130px for a toolbar, an index strip and a status line, so the page scrolled ~98px and the index fell below the fold — on the screen size a child is most likely to read on. On a short phone the floor relaxes and the contents step down with it; every viewport now sits at zero vertical and zero horizontal overflow.
- **The crease is desktop-only.** On a phone there is one page, so there is no fold: drawn there it runs straight down the middle of the picture.

## The whole-site pass (2026-12-29)

- **Sharing is one tap** (`src/ui/ShareGame.tsx`): the phone's share sheet, or the link copied where there is none. It sits
  directly under the play action on the child's page and on the finished-order card; on the game's own page it is the primary
  action. Replacing the link stays there only.
- **Inside an order the site steps back.** `SiteHeader flow` has no navigation and no "create a game"; `SiteFooter compact` is one
  strip with the service and legal links. The family area uses the compact footer too.
- **Four ranks, one size.** Buttons that stand together are the same width and height, and only the colour ranks them: sun
  (the one way on), white on ink with the step (`secondary`, sharing), sky on a 1px edge (`soft`, more to do), white on a 1px edge
  (managing, help). Anything a finger can press looks like a button; a small service action inside a sentence is an underlined link.
- **Reassurance is one card with the same three facts on every step,** as wide as the step's cards. On a phone a step that has
  just said one of them leaves it out.
- **One icon, one meaning:** `share` sends a game, `payment` is a card, `settings` manages a game, `book` is the passport.
- **Every drop-down uses `.fm-select`,** so the arrow and its spacing are ours on every device.
- **The last button says where it leads.** When finding everything has just opened the extra games, the way back reads "To the map
  and more games"; otherwise it stays "Back to the map".
- **Messages, gallery and extra games breathe with the page.** They use `--section-y` and the landing's own heading and
  container. The gallery and the messages share one white ground. The gallery keeps its own heading and its "three examples" line, so its children never
  read as the message writers' own. A message is a plain bubble with the writer's first name in bold under its tail.
  Names come from `VOICE_NAMES`; when it is missing the bubbles show without names and nothing fails, so check them after a release.

## Grounds and seams (2026-12-29)

- A full-width section stands on one flat ground, never on a fade: `--ground-white` (or `--ground-paper` on reading
  pages), `--ground-sky`, `--ground-sea`, `--ground-night`, and `--ground-sun`, which belongs to the demo alone. A soft
  spotlight behind one object (the passport, the worlds) may sit on the night as long as the edges stay the flat ground.
- Two neighbours on the same ground follow one another with no seam. Where the ground changes, `<Seam>` (`src/ui/Seam.tsx`)
  draws the change: `sunrise` into the demo, `clouds` into sky, night and the footer, `waves` down into the sea, `shore`
  and `beach` out of it. The messages alone keep the scalloped edge, under the demo.
- A new section takes a ground from this list. A new kind of seam comes from the same places (sky, sea, sun), in flat
  layers, and ends in the ground below it.
