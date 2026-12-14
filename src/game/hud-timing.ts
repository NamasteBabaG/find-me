/**
 * How long the board's HUD stays on screen. One place for every timer that
 * decides when the "who to find" card and the discoveries tray show and hide,
 * so the HUD can be tuned without hunting through components (Guy, 2026-12-14:
 * the HUD must never hide the board for long).
 *
 * The fades themselves are CSS (`--dur-2`), and a reader who asked for less
 * motion gets the same timings with no fade: the HUD simply shows and hides.
 */

/** The "who to find" card shows when a board (or the next hiding spot) opens, then fades away. */
export const MISSION_PEEK_MS = 2000;
/** A tap on the small face in the corner brings the card back for this long. */
export const MISSION_REOPEN_MS = 5000;
/** A hint needs reading time: after the hint button the card stays this long. */
export const MISSION_HINT_READ_MS = 6000;

/** The tray's welcome peek when a board opens. */
export const TRAY_PEEK_MS = 2000;
/** A new discovery: the tray opens to show it, and stays this long after the sticker lands. */
export const TRAY_FIND_PEEK_MS = 2000;
/** The reminder after the last hiding spot, when discoveries are still left. */
export const TRAY_REMINDER_MS = 3200;
/** The tray's own opening animation (`collect-sheet-in`, `--dur-2`). A sticker flies only once its slot is in place. */
export const TRAY_OPEN_MS = 300;
