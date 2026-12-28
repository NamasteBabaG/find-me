"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SceneConfig } from "@/domain/game/config";
import { currentTargetId, missionCanAdvance, type MissionState } from "@/domain/game/mission";
import { HINT_PULSE_AFTER_MS, shouldPulseHint } from "@/domain/game/hints";
import { slotFor } from "@/domain/game/replay";
import { sounds } from "../audio/sounds";
import { stageToScreen, type ViewTransform } from "../engine/viewport-math";
import { targetGeometry } from "../engine/target-geometry";
import type { ViewportApi } from "../engine/useViewport";
import { useScrollReveal } from "../engine/useScrollReveal";
import { fireParty, warmParty } from "../engine/party-launch";
import type { Burst } from "../engine/party";
import { SceneViewport, targetStagePoint, type Hit } from "./SceneViewport";
import { MissionCard } from "./MissionCard";
import { SceneDialog } from "./SceneDialog";
import { ToolIcon } from "./ToolIcon";
import { CloudBank } from "./Clouds";
import { GoldStar } from "./GoldStar";
import { resolveDemoDisplay, resolveDisplayBoardUrl } from "../engine/board-display";
import { FLIGHT_MS, StarFlight, flightLift, type FlightPath } from "./StarFlight";
import { StarTray } from "./StarTray";
import { DestinationSticker } from "@/app/home/DestinationSticker";
import { PassportCompletion } from "./PassportCompletion";
import { Collection, type Arrival } from "./Collection";
import { discoveryHintRect, nextDiscoveryHint, type DiscoveryHintLevel } from "@/domain/adventure/discovery-guidance";
import { isPassportBoard } from "@/domain/passport/passport";
import type { PlayStore } from "../store/play-store";
import { useGameText } from "../i18n";
import { QA_HOME_SIGN_IN, useHomeQaRecovery } from "@/ui/qa/HomeQaRecovery";
import { getDict } from "@/i18n";
import { Icon } from "@/ui/Icon";
import { MISSION_HINT_READ_MS, MISSION_REOPEN_MS } from "../hud-timing";
import { useMissionReveal } from "./useMissionReveal";

/** How long the clouds take to part. Matches the CSS transition. */
const CURTAIN_MS = 900;
/** How long the words on the HUD stay open before folding to face + stars + hint. */
const QUIET_AFTER_MS = MISSION_HINT_READ_MS;
/** A brief pause lets the eye finish searching before the phone controls return. */
export const CHROME_RETURN_MS = 600;
/** Cloud opacity finishes after its 900ms transform. Hidden banks can idle. */
export const CURTAIN_SETTLE_MS = 1000;
/**
 * When the gold star sets off after a find. On a three-hide board the camera
 * first settles on the child (450ms) and the bubble pops, so the star visibly
 * comes out of the child rather than out of a moving picture; a five-hide
 * board keeps the search view, so the star leaves as soon as the bubble is up.
 */
const STAR_LAUNCH_MS = 650;
const STAR_LAUNCH_FREE_MS = 350;
/** How long the "next place is open" toast stays before leaving the board to the child. Short, because the
 *  HUD keeps the way forward once it has gone. */
const UNLOCK_TOAST_MS = 4000;
/** A discovery's card slides into the album: a short note, never a wall. */
const ALBUM_TOAST_MS = 2600;

interface Props {
  scene: SceneConfig;
  mission: MissionState;
  store: PlayStore;
  onBack: () => void;
  onSceneComplete: () => void;
}

/** The finished picture gets its own moment, three volleys of paper and the fireworks, before any card covers it. */
export const FINALE_MS = 1600;
/** Long enough to read what she says. 1500 gave a reading child about a second. */
const FOUND_MS = 2200;
/**
 * The page-turn between two missions is the cloud curtain closing and opening
 * again. The swap to the next child happens while it is shut: the clouds take
 * TURN_CLOSE_MS to close (matches the CSS), the swap lands just after, and the
 * curtain is let go a beat later so the new child is never seen arriving.
 */
const TURN_CLOSE_MS = 560;
const TURN_HOLD_MS = 160;

/** One world: viewport + mission card + top bar + feedback choreography. */
export function ScenePlayer({ scene, mission, store, onBack, onSceneComplete }: Props) {
  const { g, tf } = useGameText();
  const apiRef = useRef<ViewportApi | null>(null);
  // The transform as of the latest paint. The api object above is handed over
  // at layout and on resize, so its transform is stale after a zoom; the
  // render prop below sees every frame, and a star must set off from where
  // the child is on screen NOW.
  const liveTransform = useRef<ViewTransform | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<HTMLDivElement | null>(null);
  const trayRef = useRef<HTMLSpanElement | null>(null);
  // Saved progress is authoritative and synchronous; this counter owns only
  // the presentation. Keep the next slot dark from the hit through landing,
  // not merely while flight exists (which blinked 0→1→0→1 during launch).
  const [landedStars, setLandedStars] = useState(() => Object.keys(mission.found).length);
  const [flight, setFlight] = useState<{ key: number; path: FlightPath } | null>(null);
  /** A star is on its way (launch pending or in the air): the tray waits for it. */
  const flying = useRef(false);
  const starTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => starTimers.current.forEach(clearTimeout), []);
  // Bubbles live in stage pixels and are projected to the screen on every render
  // (see the SceneViewport render prop), so they stay glued to the sprite while
  // the "found" zoom plays.
  const [bubble, setBubble] = useState<{ text: string; x: number; y: number; key: number } | null>(null);
  /** The one box every burst of this picture is thrown in. */
  const partyRef = useRef<HTMLDivElement | null>(null);
  const flavour = scene.celebration.kind;
  const party = useCallback((burst: Burst) => fireParty(partyRef.current, { flavour, ...burst }), [flavour]);
  useEffect(warmParty, []);
  const [now, setNow] = useState(() => Date.now());
  const [showComplete, setShowComplete] = useState(false);
  const [staying, setStaying] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const free = mission.playMode === "find-any";
  const dispatch = store.dispatch;
  // The book's board for this scene: its discoveries are tappable, and the
  // finish card shows its postcard. Null on every game without an album.
  const board = store.albumBoard();
  const avatarUrl = store.config.child.avatarUrl;
  const demo = useMemo(() => store.demo ? resolveDemoDisplay(scene, board, avatarUrl) : null, [store.demo, scene, board, avatarUrl]);
  const baseUrl = demo?.scene.art.base ?? resolveDisplayBoardUrl(scene, board ?? undefined);
  const guided = board?.collectionUi === "guided-v1";
  const [selectedDiscovery, setSelectedDiscovery] = useState<string | null>(null);
  const [discoveryHint, setDiscoveryHint] = useState<DiscoveryHintLevel>(0);
  const collectedIds = store.replay?.discoveryIds ?? (store.album?.discoveries ?? []).filter(d => d.boardSlug === scene.slug).map(d => d.discoveryId);
  const focusedDiscovery = board?.discoveries.find(d => d.id === selectedDiscovery && !collectedIds.includes(d.id));
  const discoveryRegion = focusedDiscovery ? discoveryHintRect(focusedDiscovery.hitRect, discoveryHint) : null;
  const selectDiscovery = (id: string | null) => { setSelectedDiscovery(id); setDiscoveryHint(0); };
  const requestDiscoveryHint = () => {
    if (!focusedDiscovery || turn || loadFailed || !revealed) return;
    const level = nextDiscoveryHint(discoveryHint);
    setDiscoveryHint(level);
    const region = discoveryHintRect(focusedDiscovery.hitRect, level);
    if (region) apiRef.current?.focusOn(region.x + region.w / 2, region.y + region.h / 2, level === 2 ? 1.5 : 2.5, 450);
  };
  const [albumToast, setAlbumToast] = useState<{ key: number; text: string } | null>(null);
  // The sticker of a discovery just collected flies from the tap into the collection; a repeat tap only wiggles it.
  const [arrival, setArrival] = useState<Arrival | null>(null);
  const [repeatTap, setRepeatTap] = useState<{ id: string; key: number } | null>(null);
  useEffect(() => {
    if (!albumToast) return;
    const t = setTimeout(() => setAlbumToast(null), ALBUM_TOAST_MS);
    return () => clearTimeout(t);
  }, [albumToast]);

  // The hint pulse needs one moment, not a clock. A one-second tick re-rendered the whole board to learn whether
  // twenty seconds had passed: 5-14 ms of a slow tablet's main thread every second, a dropped frame while dragging
  // (2026-10-06 measurement). Now the board re-renders once, when they have.
  useEffect(() => {
    if (mission.phase !== "searching") return;
    const due = mission.missionStartedAt + HINT_PULSE_AFTER_MS - Date.now();
    if (due <= 0) { setNow(Date.now()); return; }
    const id = setTimeout(() => setNow(Date.now()), due);
    return () => clearTimeout(id);
  }, [mission.phase, mission.missionStartedAt]);

  // The curtain is drawn shut from the very first render and opens only when
  // the viewport has a size AND every picture has decoded. There is no frame,
  // not even the first, in which the world is visible without the child in it.
  const [viewportReady, setViewportReady] = useState(false);
  const [compact, setCompact] = useState(false);
  const [gestureActive, setGestureActive] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  useEffect(() => {
    if (!compact) { setChromeHidden(false); return; }
    if (gestureActive) { setChromeHidden(true); return; }
    const timer = setTimeout(() => setChromeHidden(false), CHROME_RETURN_MS);
    return () => clearTimeout(timer);
  }, [compact, gestureActive]);
  const [viewportSize, setViewportSize] = useState("");
  const [assetsReady, setAssetsReady] = useState(false);
  const [visibleAssetsReady, setVisibleAssetsReady] = useState(false);
  const onReady = useCallback((api: ViewportApi) => {
    apiRef.current = api;
    setViewportReady(true);
    setCompact(api.viewport.width <= 720 || api.viewport.height <= 500);
    setViewportSize(`${api.viewport.width}:${api.viewport.height}`);
  }, []);
  const onAssetsReady = useCallback(() => setAssetsReady(true), []);
  const onVisibleAssetsReady = useCallback((ready: boolean) => {
    // A cold image can finish before a queued ResizeObserver notification.
    // Fit the real box while the initial curtain is still closed too.
    if (ready && mission.phase === "intro") apiRef.current?.reset(0);
    setVisibleAssetsReady(ready);
  }, [mission.phase]);
  // Something the board cannot open without did not load: the picture, or the
  // child. A calm screen with one big button, no red, and the way back.
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const onAssetsFailed = useCallback(() => setLoadFailed(true), []);
  const retryLoad = () => {
    setLoadFailed(false);
    setRetryToken((n) => n + 1);
  };
  const homeQa = useHomeQaRecovery(store.demo, loadFailed, () => { if (loadFailed) retryLoad(); });
  // The clouds close over the board while the found child is swapped for the
  // next one, so nobody sees the next hiding spot pop into the picture.
  const [turn, setTurn] = useState(false);
  const [turnSwapped, setTurnSwapped] = useState(false);
  const revealed = useScrollReveal(stageRef, store.demo, viewportReady && assetsReady && visibleAssetsReady);
  const curtainOpen = revealed && !turn && !loadFailed;
  const [curtainSettled, setCurtainSettled] = useState(false);
  useEffect(() => {
    setCurtainSettled(false);
    if (!curtainOpen) return;
    const timer = setTimeout(() => setCurtainSettled(true), CURTAIN_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [curtainOpen]);
  // The clouds are heard as well as seen: air and a harp run as they part, air alone as they close for the
  // next child. Never for a picture that failed to load, and silent until a tap has unlocked sound (the
  // landing demo opens on scroll, so it stays quiet there).
  const curtainWasOpen = useRef(false);
  useEffect(() => {
    if (curtainOpen === curtainWasOpen.current) return;
    curtainWasOpen.current = curtainOpen;
    if (loadFailed) return;
    party({ kind: curtainOpen ? "part" : "shut" });
    try { sounds().play(curtainOpen ? "cloudsOpen" : "cloudsClose"); } catch { /* Optional audio never holds the curtain. */ }
  }, [curtainOpen, loadFailed, party]);
  // A visit means the board is decoded, visible and playable; prefetch/navigation are not visits.
  const visitReported = useRef(false);
  useEffect(() => {
    const report = () => {
      if (visitReported.current || !revealed || loadFailed || turn || document.hidden
        || (mission.phase !== "searching" && mission.phase !== "complete")) return;
      visitReported.current = true; store.boardReady?.(scene.slug);
    };
    const timer = setTimeout(report, CURTAIN_MS);
    document.addEventListener("visibilitychange", report);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", report); };
  }, [revealed, loadFailed, turn, mission.phase, scene.slug, store]);
  // The found choreography ends with the swap, and the swap must not depend on
  // the feedback that started it: it used to be scheduled inside the feedback
  // effect, and the moment FOUND_DONE cleared the feedback that effect's
  // cleanup cancelled the timer that would have ended the page-turn - the board
  // stayed under a white wash for the rest of the world. So the timer lives in
  // a ref, and only unmounting clears it.
  const foundTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const bubbleSequence = useRef(0);
  useEffect(() => () => { clearTimeout(foundTimer.current); clearTimeout(bubbleTimer.current); }, []);
  useEffect(() => {
    if (!turn) return;
    const swap = setTimeout(() => {
      dispatch({ type: "FOUND_DONE", now: Date.now() });
      // Finish the reset while fully covered, not halfway through reopening.
      apiRef.current?.reset(0);
      setTurnSwapped(true);
    }, TURN_CLOSE_MS);
    return () => {
      clearTimeout(swap);
    };
  }, [turn, dispatch]);
  useEffect(() => {
    if (!turn || !turnSwapped || !visibleAssetsReady || loadFailed) return;
    // Start the short covered hold AFTER the actual new image is decoded.
    // A resize restarts it, with the final camera already fitted underneath.
    apiRef.current?.reset(0);
    const open = setTimeout(() => {
      // Sample the real box once more: mobile browser chrome can change it
      // before ResizeObserver delivers its notification.
      apiRef.current?.reset(0);
      setTurnSwapped(false); setTurn(false);
    }, TURN_HOLD_MS);
    return () => clearTimeout(open);
  }, [turn, turnSwapped, visibleAssetsReady, viewportSize, loadFailed]);

  useEffect(() => {
    if (!revealed || mission.phase !== "intro") return;
    const api = apiRef.current;
    if (!api) return;
    const intro = scene.intro;
    // Let the clouds part before the camera starts moving, so the pan is seen.
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (intro) {
      api.focusOn(intro.from.x, intro.from.y, intro.from.zoom, 0);
      timers.push(setTimeout(() => api.focusOn(intro.to.x, intro.to.y, intro.to.zoom, intro.durationMs), CURTAIN_MS * 0.6));
      timers.push(setTimeout(() => dispatch({ type: "START", now: Date.now() }), CURTAIN_MS * 0.6 + intro.durationMs + 200));
    } else {
      timers.push(setTimeout(() => dispatch({ type: "START", now: Date.now() }), CURTAIN_MS));
    }
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealed, scene.slug]);

  /**
   * The path of the star: from the found child's head, in screen space as of
   * this frame, to the centre of the slot it will light. Everything is
   * measured against the scene box, which is where the flight is drawn.
   * Null when the tray is not mounted yet.
   */
  const flightPath = useCallback(
    (targetId: string, slot: number): FlightPath | null => {
      const root = sceneRef.current;
      const transform = liveTransform.current;
      const target = scene.targets.find((t) => t.id === targetId);
      if (!root || !transform || !target) return null;
      const p = targetStagePoint(scene, target, mission.plan.variants[targetId] ?? "A");
      const from = stageToScreen(transform, p.x, p.y);
      const tray = trayRef.current;
      const visible = (el: Element | null | undefined) => {
        const r = el?.getBoundingClientRect();
        return r && r.width > 0 ? r : null;
      };
      // The slot itself; the tray, if the slots have no size; the card, if the tray is folded away.
      const to = visible(tray?.children[slot]) ?? visible(tray) ?? visible(root.querySelector(".mission"));
      if (!to) return null;
      const box = root.getBoundingClientRect();
      return { from, to: { x: to.left + to.width / 2 - box.left, y: to.top + to.height / 2 - box.top } };
    },
    [scene, mission.plan.variants],
  );

  // Tap sounds have already been scheduled by dispatch. React owns the
  // visual choreography and deliberately timed star/finish sounds.
  const fb = mission.lastFeedback;
  useEffect(() => {
    if (!fb) return;
    clearTimeout(bubbleTimer.current);
    setBubble(null);
    setAnnouncement("");
    const api = apiRef.current;
    const placeBubble = (targetId: string, text: string) => {
      const target = scene.targets.find((t) => t.id === targetId);
      if (!target) return;
      const variant = mission.plan.variants[targetId] ?? "A";
      const p = targetStagePoint(scene, target, variant);
      setBubble({ text, x: p.x, y: p.y, key: ++bubbleSequence.current });
      setAnnouncement(text);
    };
    switch (fb.kind) {
      case "hit": {
        const target = scene.targets.find((t) => t.id === fb.targetId);
        // Five-hide play keeps the search view during the celebration. Both
        // modes replace the child and reset the view behind the cloud turn.
        if (!free && target && api) {
          const variant = mission.plan.variants[fb.targetId] ?? "A";
          const { center } = targetGeometry(scene, target, variant);
          api.focusOn(center.x, center.y, Math.max(1.6, api.live().scale / api.fit), 450);
        }
        // Position immediately in stage space. Camera motion then moves this
        // same bubble; there is no delayed second instance after a new event.
        placeBubble(fb.targetId, fb.bubble);
        if (free) setAnnouncement(`${fb.bubble} ${store.replay ? g.replay.stars : g.scene.starEarned}`);
        const camera = liveTransform.current;
        if (target && camera) {
          const { center } = targetGeometry(scene, target, mission.plan.variants[fb.targetId] ?? "A");
          party({ kind: "find", step: Object.keys(mission.found).length, ...stageToScreen(camera, center.x * scene.art.width, center.y * scene.art.height) });
        }
        // The gold star: out of the child, into the tray. The slot it lands
        // in is the next dark one; the tray lights it when the flight ends,
        // by this timer and not by the animation - a browser that draws no
        // motion still hands out the star.
        {
          const foundCount = Object.keys(mission.found).length;
          const slot = foundCount - 1;
          const land = (at?: FlightPath["to"]) => {
            flying.current = false;
            setFlight(null);
            setLandedStars(foundCount);
            if (at) party({ kind: "land", ...at });
            // Each star of the picture lands a little higher than the last.
            sounds().play("star", { pitch: STAR_CLIMB_SEMITONES[Math.min(slot, STAR_CLIMB_SEMITONES.length - 1)] });
          };
          starTimers.current.forEach(clearTimeout);
          starTimers.current = [];
          flying.current = true;
          const launch = setTimeout(() => {
            const path = flightPath(fb.targetId, slot);
            // A missing layout or reduced-motion preference may skip the
            // flight, never the already-earned star or its visible arrival.
            if (!path || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { land(); return; }
            setFlight({ key: Date.now(), path });
            party({ kind: "trail", ...path.from, to: path.to, lift: flightLift(path), ms: FLIGHT_MS });
            starTimers.current.push(setTimeout(() => land(path.to), FLIGHT_MS));
          }, free ? STAR_LAUNCH_FREE_MS : STAR_LAUNCH_MS);
          starTimers.current.push(launch);
        }
        // The last child of the board has nobody to be swapped for: the
        // celebration follows straight on, with no clouds in between.
        const last = Object.keys(mission.found).length >= mission.plan.order.length;
        clearTimeout(foundTimer.current);
        foundTimer.current = setTimeout(() => {
          setBubble(null);
          setAnnouncement("");
          if (last) dispatch({ type: "FOUND_DONE", now: Date.now() });
          else setTurn(true);
        }, FOUND_MS);
        return;
      }
      case "wrongTarget": {
        placeBubble(fb.targetId, fb.bubble);
        bubbleTimer.current = setTimeout(() => { setBubble(null); setAnnouncement(""); }, 2600);
        dispatch({ type: "CLEAR_FEEDBACK" });
        return;
      }
      case "miss":
        dispatch({ type: "CLEAR_FEEDBACK" });
        return;
      case "bonus": {
        if (scene.bonus) {
          const slot = mission.plan.bonusVariant === "A" ? scene.bonus.slots[0] : scene.bonus.slots[1];
          setBubble({ text: fb.bubble, x: slot.x * scene.art.width, y: slot.y * scene.art.height, key: Date.now() });
          setAnnouncement(fb.bubble);
        }
        bubbleTimer.current = setTimeout(() => { setBubble(null); setAnnouncement(""); }, 1800);
        dispatch({ type: "CLEAR_FEEDBACK" });
        return;
      }
      case "ambient": {
        const a = scene.ambient.find((x) => x.id === fb.ambientId);
        if (a?.reaction) {
          setBubble({ text: a.reaction, x: (a.x + a.w / 2) * scene.art.width, y: a.y * scene.art.height, key: Date.now() });
          setAnnouncement(a.reaction);
        }
        bubbleTimer.current = setTimeout(() => { setBubble(null); setAnnouncement(""); }, 1600);
        dispatch({ type: "CLEAR_FEEDBACK" });
        return;
      }
      case "hint":
        if (fb.level === 3 && api) {
          const id = currentTargetId(mission);
          const target = id ? scene.targets.find((t) => t.id === id) : null;
          if (target) {
            const { hintZone } = targetGeometry(scene, target, mission.plan.variants[target.id] ?? "A");
            api.focusOn(hintZone.x, hintZone.y, 1.8, 600);
          }
        }
        dispatch({ type: "CLEAR_FEEDBACK" });
        return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fb]);

  // Celebrate a finish earned in this visit, not saved/account finds adopted
  // on entry. A completed revisit should leave the board and replay available.
  const previousPhase = useRef(mission.phase);
  useEffect(() => {
    const justFound = previousPhase.current === "found";
    previousPhase.current = mission.phase;
    if (mission.phase !== "complete" || !justFound) return;
    onSceneComplete();
    try { sounds().play("fanfare"); } catch { /* Optional audio cannot interrupt the earned completion. */ }
    party({ kind: "finale" });
    const t = setTimeout(() => setShowComplete(true), FINALE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mission.phase]);

  const onHit = useCallback(
    (hit: Hit) => {
      // The next patch is already swapped while the curtain is still closed.
      // It cannot be found until the player can actually see the new board.
      if (turn || !revealed || loadFailed || (guided && ((mission.phase !== "searching" && mission.phase !== "complete") || showComplete))) return;
      sounds().unlock();
      switch (hit.kind) {
        case "target":
          dispatch({ type: "TAP_TARGET", targetId: hit.id, now: Date.now() });
          break;
        case "discovery": {
          // Not a mission and not a star: a card for the album, once. The
          // reaction is short and the search goes on around it.
          const found = board?.discoveries.find((d) => d.id === hit.id);
          if (!found) break;
          const result = store.collectDiscovery(hit.id);
          if (result === "none") break;
          sounds().play(result === "collected" ? "discovery" : "tap");
          clearTimeout(bubbleTimer.current);
          const words = guided ? g.collection : g.album;
          const text = tf(store.replay || store.demo ? (result === "collected" ? g.replay.found : g.replay.already) : (result === "collected" ? words.collected : words.again), { name: found.name });
          const cx = (found.hitRect.x + found.hitRect.w / 2) * scene.art.width;
          const cy = (found.hitRect.y + found.hitRect.h / 2) * scene.art.height;
          setBubble({ text: result === "again" ? text : found.name, x: cx, y: found.hitRect.y * scene.art.height, key: ++bubbleSequence.current });
          setAnnouncement(text);
          if (result === "collected") {
            if (selectedDiscovery === hit.id) { setSelectedDiscovery(null); setDiscoveryHint(0); }
            // Guided boards watch the sticker fly into the collection; older books get the short toast.
            const transform = liveTransform.current;
            if (transform) party({ kind: "discovery", ...stageToScreen(transform, cx, cy) });
            if (guided && transform) setArrival({ id: hit.id, from: stageToScreen(transform, cx, cy), key: Date.now() });
            else setAlbumToast({ key: Date.now(), text });
          } else if (guided) {
            setRepeatTap({ id: hit.id, key: Date.now() });
          }
          bubbleTimer.current = setTimeout(() => { setBubble(null); setAnnouncement(""); }, 1800);
          break;
        }
        case "bonus":
          dispatch({ type: "TAP_BONUS" });
          break;
        case "ambient":
          dispatch({ type: "TAP_AMBIENT", ambientId: hit.id });
          break;
        case "miss":
          dispatch({ type: "TAP_MISS", x: hit.x, y: hit.y });
          break;
      }
    },
    [dispatch, party, turn, board, store, scene, g, tf, guided, revealed, loadFailed, mission.phase, showComplete, selectedDiscovery],
  );

  const currentId = currentTargetId(mission);
  const currentTarget = scene.targets.find((t) => t.id === currentId) ?? null;
  const currentSlot = currentId ? slotFor(scene, currentId, mission.plan.variants[currentId] ?? "A") : null;
  const elapsed = mission.phase === "searching" ? now - mission.missionStartedAt : 0;
  const hintPulse = mission.phase === "searching" && shouldPulseHint({ misses: mission.misses, elapsedMs: elapsed, hintLevel: mission.hintLevel });

  // The face, the stars and the hint button never fold; only the words do,
  // a few seconds after they change, and they unfold whenever there is
  // something new to read: a hint, a find, a new mission, or a tap on the card.
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    setQuiet(false);
    if (mission.phase !== "searching") return;
    const t = setTimeout(() => setQuiet(true), QUIET_AFTER_MS);
    return () => clearTimeout(t);
  }, [mission.phase, mission.currentIndex, mission.hintLevel, mission.lastFeedback]);
  const foundIds = Object.keys(mission.found);
  const total = mission.plan.order.length;
  const advanceAt = mission.findsRequiredToAdvance ?? total;
  const canAdvance = !store.demo && free && missionCanAdvance(mission);
  const advanceLabel = store.nextScene() ? g.scene.canContinue : g.complete.bag;
  const advance = () => { const next = store.nextScene(); if (next) store.openScene(next); else store.openPassport(); };
  // A find the account brought from another device has no flight: its star
  // lights as soon as no star of this board's own is in the air.
  useEffect(() => {
    if (!flying.current) setLandedStars((n) => Math.max(n, foundIds.length));
  }, [foundIds.length, flight]);
  const starsLanded = Math.min(foundIds.length, landedStars);
  // "The next place is open" is one moment, not a wall: the toast leaves the
  // board on its own, and the HUD keeps the way forward.
  const unlockToast = !store.replay && canAdvance && foundIds.length === advanceAt && mission.phase === "searching" && !turn && !staying;
  // The "who to find" card is glass and does not stay (Guy, 2026-12-14). It is
  // held while the clouds are shut, while the child is found and the star flies
  // into it, and while a keyboard's focus is in it; let go, it lingers two
  // seconds and fades, so every board opens with it. The landing demo keeps it:
  // a visitor has not been told who to find yet.
  const [missionHeld, setMissionHeld] = useState(false);
  useEffect(() => setMissionHeld(false), [scene.slug, mission.currentIndex]);
  const missionPinned = store.demo || !curtainOpen || (mission.phase !== "searching" && mission.phase !== "complete") || missionHeld;
  const missionReveal = useMissionReveal(missionPinned);
  // A stuck player is offered the hint once: the card comes back with its
  // pulsing button for a while, then the face in the corner keeps pulsing.
  const revealMission = missionReveal.reveal;
  useEffect(() => { if (hintPulse) revealMission(MISSION_REOPEN_MS); }, [hintPulse, revealMission]);
  useEffect(() => {
    if (!unlockToast) return;
    const t = setTimeout(() => setStaying(true), UNLOCK_TOAST_MS);
    return () => clearTimeout(t);
  }, [unlockToast]);

  return (
    <div ref={sceneRef} className={`scene${compact ? " scene--compact" : ""}`} data-chrome-hidden={compact && chromeHidden} data-replay={!!store.replay} data-mission-phase={mission.phase} data-found-count={foundIds.length} data-turning={turn} style={{ ["--scene-sky" as string]: scene.art.palette.sky, ["--scene-accent" as string]: scene.art.palette.accent }}>
      <header className="scene__bar">
        {store.demo ? (
          <span />
        ) : (
          <button type="button" className="scene__btn" onClick={() => onBack()} aria-label={g.scene.backToMap}>
            <ToolIcon name="map" />
          </button>
        )}
        {total > 1 ? (
          <div className="scene__title">
            <span className="scene__name">{scene.name}</span>
            <span className="scene__count">
              {free ? foundIds.length : Math.min(mission.currentIndex + 1, total)}/{total}
            </span>
          </div>
        ) : null}
        <div className="scene__tools" inert={compact && chromeHidden ? true : undefined} aria-hidden={compact && chromeHidden ? true : undefined}>
          <button type="button" className="scene__btn scene__camera" disabled={turn || !revealed || loadFailed} onClick={() => apiRef.current?.zoomBy(1.5)} aria-label={g.scene.zoomIn}>
            <ToolIcon name="zoom-in" />
          </button>
          <button type="button" className="scene__btn scene__camera" disabled={turn || !revealed || loadFailed} onClick={() => apiRef.current?.zoomBy(1 / 1.5)} aria-label={g.scene.zoomOut}>
            <ToolIcon name="zoom-out" />
          </button>
          {(
            <>
              <button type="button" className="scene__btn scene__camera" disabled={turn || !revealed || loadFailed} onClick={() => apiRef.current?.reset()} aria-label={g.scene.reset}>
                <ToolIcon name="fit" />
              </button>
              <button type="button" className="scene__btn scene__sound" onClick={store.toggleMute} aria-pressed={store.muted} aria-label={store.muted ? g.scene.unmute : g.scene.mute}>
                <ToolIcon name={store.muted ? "sound-off" : "sound-on"} />
              </button>
            </>
          )}
        </div>
      </header>

      <div className="scene__stage" ref={stageRef} aria-busy={!curtainOpen && !loadFailed}>
        <SceneViewport scene={demo?.scene ?? scene} baseUrl={baseUrl} mission={mission} hintLevel={mission.hintLevel} bonusFound={mission.bonusFound} discoveries={board?.discoveries} onHit={onHit} onReady={onReady} onGestureChange={setGestureActive} onAssetsReady={onAssetsReady} onVisibleAssetsReady={onVisibleAssetsReady} onAssetsFailed={onAssetsFailed} retryToken={retryToken} ariaLabel={tf(g.scene.sceneAria, { name: scene.name })} keyboardHint={g.scene.keyboardHint}
          followsCamera={!!bubble || !!(discoveryRegion && !turn && revealed)}>
          {(vp) => {
            liveTransform.current = vp.transform;
            const p = bubble ? stageToScreen(vp.transform, bubble.x, bubble.y) : null;
            const half = Math.min(130, Math.max(48, (vp.viewport.width - 32) / 2));
            const region = discoveryRegion && !turn && revealed ? discoveryRegion : null;
            const rp = region ? stageToScreen(vp.transform, region.x * scene.art.width, region.y * scene.art.height) : null;
            return <>
              {region && rp ? <div className={`discovery-hint-region${discoveryHint === 3 ? " discovery-hint-region--exact" : ""}`} aria-hidden style={{ left: rp.x, top: rp.y, width: region.w * scene.art.width * vp.transform.scale, height: region.h * scene.art.height * vp.transform.scale }} /> : null}
              {bubble && p ? <SpeechBubble key={bubble.key} text={bubble.text} x={Math.max(half + 8, Math.min(vp.viewport.width - half - 8, p.x))} y={Math.max(100, Math.min(vp.viewport.height - 12, p.y))} /> : null}
            </>;
          }}
        </SceneViewport>
        <div ref={partyRef} className="celebration" aria-hidden />
        {mission.phase === "intro" ? <div className="scene__intro-veil" aria-hidden /> : null}
        <div className={`scene__curtain${curtainOpen ? ` is-open${curtainSettled ? " is-settled" : ""}` : ""}`} aria-hidden>
          <CloudBank side="l" />
          <CloudBank side="r" />
        </div>
        {loadFailed && !showComplete ? (
          <SceneLoadError qaRequired={homeQa?.required} demo={store.demo} onRetry={retryLoad} onBack={store.demo ? undefined : onBack} />
        ) : null}
      </div>

      {/* Outside aria-busy stage so assistive technology hears the loading status immediately. */}
      {!curtainOpen && !loadFailed ? <div className="scene__loading" role="status" aria-live="polite" aria-atomic="true" data-turn={turn}>
        {/* Between two hides the clouds hold the child's own stars, the new one among them. The words wait: they are
            only for a picture that is late. */}
        {turn ? <StarTray lit={foundIds.length} total={total} size={total > 3 ? "md" : "lg"} /> : <span className="scene__loading-stars" aria-hidden="true"><span><GoldStar /></span><span><GoldStar /></span><span><GoldStar /></span></span>}
        <span>{turn ? g.scene.loadingNext : g.scene.loadingWorld}</span>
      </div> : null}

      {flight ? <StarFlight key={flight.key} path={flight.path} /> : null}
      {guided && board ? <Collection board={board} scene={demo?.scene ?? scene} collectedIds={collectedIds} selectedId={selectedDiscovery} hintLevel={discoveryHint} obscured={compact && chromeHidden} searchComplete={mission.phase === "complete"} disabled={turn || !revealed || loadFailed || showComplete || (mission.phase !== "searching" && mission.phase !== "complete")} muted={store.muted} arrival={arrival} repeat={repeatTap} onSelect={selectDiscovery} onHint={requestDiscoveryHint} /> : null}
      {albumToast ? (
        <div key={albumToast.key} className="scene__album-toast" role="status">
          <Icon name="card" /> {albumToast.text}
        </div>
      ) : null}

      <span className="game__announcement" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
      {mission.phase !== "complete" || free ? (
        <MissionCard
          index={Math.min(mission.currentIndex + 1, total)}
          total={total}
          target={currentTarget}
          found={foundIds}
          order={mission.plan.order}
          stars={starsLanded}
          trayRef={trayRef}
          hintLevel={mission.hintLevel}
          hintPulse={hintPulse}
          hintText={currentSlot?.hintText ?? null}
          repeatLastHint={guided}
          onHint={() => {
            if (turn || loadFailed || !revealed || mission.phase !== "searching") return;
            missionReveal.reveal(MISSION_HINT_READ_MS);
            if (guided) { setSelectedDiscovery(null); setDiscoveryHint(0); }
            if (guided && mission.hintLevel >= 3 && currentTarget) {
              const { hintZone } = targetGeometry(scene, currentTarget, mission.plan.variants[currentTarget.id] ?? "A");
              apiRef.current?.focusOn(hintZone.x, hintZone.y, 1.8, 600);
            } else dispatch({ type: "REQUEST_HINT" });
          }}
          avatarUrl={currentTarget?.qaPortraitUrl ?? demo?.avatarUrl ?? avatarUrl}
          childName={store.config.child.name}
          quiet={quiet}
          obscured={compact && chromeHidden}
          away={!missionReveal.shown}
          onReveal={() => missionReveal.reveal(MISSION_REOPEN_MS)}
          onHold={setMissionHeld}
          onExpand={() => setQuiet(false)}
          minimal={false}
          findAny={free}
          findsRequiredToAdvance={advanceAt}
          onAdvance={canAdvance && mission.phase !== "found" && !turn ? advance : undefined}
          advanceLabel={advanceLabel}
          replay={!!store.replay}
          showReplayNote={!store.demo}
          onReplay={mission.phase === "complete" && !showComplete ? () => store.replayScene() : undefined}
        />
      ) : null}

      {unlockToast ? (
        <section className="scene__advance" aria-label={advanceLabel}>
          <StarTray lit={advanceAt} total={advanceAt} size="md" celebrate />
          <p>{store.nextScene() ? g.scene.unlocked : g.scene.journeyFinished}</p>
          {/* The choice, said plainly: going on is allowed, the postcard is not yet earned. */}
          {board ? <p className="scene__advance-note">{tf(total - foundIds.length === 1 ? g.album.postcardRemainingOne : g.album.postcardRemaining, { remaining: total - foundIds.length })}</p> : null}
          <div className="scene__advance-actions">
            <button type="button" className="fm-btn" onClick={advance}>{advanceLabel}</button>
            <button type="button" className="fm-btn fm-btn--ghost" onClick={() => setStaying(true)}>{g.scene.keepSearching}</button>
          </div>
        </section>
      ) : null}

      {mission.phase === "complete" && showComplete ? (
        !store.replay && board && isPassportBoard(board) && store.album ? <PassportCompletion scene={demo?.scene ?? scene} store={store} onStay={() => setShowComplete(false)} /> : <SceneCompleteCard scene={scene} bonusFound={mission.bonusFound} hintsUsed={Object.values(mission.found).reduce((n, r) => n + r.hintsUsed, 0)} store={store} remaining={guided && board ? board.discoveries.filter((d) => !collectedIds.includes(d.id)).length : 0} onStay={guided ? () => setShowComplete(false) : undefined} />
      ) : null}
    </div>
  );
}

/** Shared presentation for recoverable scene loading failures. */
export function SceneLoadError({ qaRequired = false, demo = false, onRetry, onBack }: { qaRequired?: boolean; demo?: boolean; onRetry: () => void; onBack?: () => void }) {
  const { g, locale } = useGameText();
  const qaCopy = getDict(locale).travelPassport;
  return <SceneDialog className="scene__retry" labelledBy="scene-retry-title" modal={!demo} onEscape={onBack}>
    <div className="scene__retry-card">
      <span className="scene__retry-cloud" aria-hidden><Icon name="cloud" /></span>
      <h2 id="scene-retry-title" className="scene__retry-title">{qaRequired ? qaCopy.qaHomeExpired : g.scene.loadTitle}</h2>
      {qaRequired
        ? <a className="fm-btn fm-btn--lg" href={QA_HOME_SIGN_IN} target="_blank" rel="noopener noreferrer">{qaCopy.qaSignIn} ↗</a>
        : <button type="button" className="fm-btn fm-btn--lg" onClick={onRetry}>{g.scene.loadRetry}</button>}
      {onBack ? <button type="button" className="fm-btn fm-btn--white" onClick={onBack}>{g.scene.loadBack}</button> : null}
    </div>
  </SceneDialog>;
}

function SpeechBubble({ text, x, y }: { text: string; x: number; y: number }) {
  return (
    <div className="bubble" style={{ left: x, top: y }} aria-hidden>
      {text}
    </div>
  );
}

/** The board's stars pop in one after another, this far apart. Matches the CSS stagger. */
const STAR_POP_START_MS = 200;
const STAR_POP_GAP_MS = 260;
/** Each star a little higher than the one before: a climb, not five identical dings. */
const STAR_CLIMB_SEMITONES = [0, 2, 4, 5, 7];

/**
 * One primary action, always the way forward. Staying is the one secondary, and only while there is
 * something left to find here; replay and the map are quiet icons. The scene's toolbar is behind this
 * overlay, so its map exit must stay reachable even when there are no discoveries left to Stay for.
 */
export function SceneCompleteCard({ scene, bonusFound, hintsUsed, store, remaining, onStay }: { scene: SceneConfig; bonusFound: boolean; hintsUsed: number; store: PlayStore; remaining: number; onStay?: () => void }) {
  const { g, tf } = useGameText();
  const next = store.nextScene();
  const allDone = next === null;
  const primaryReturnsToMap = allDone && Boolean(store.round?.active);
  const hasStay = Boolean(onStay && remaining > 0);
  // The board's own stars, all of them, one after another. What the world
  // has collected is for the map and the bag, not for this moment (Guy).
  const stars = scene.targets.length;
  const starsRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const timers = Array.from({ length: stars }, (_, i) => setTimeout(() => {
      sounds().play("star", { pitch: STAR_CLIMB_SEMITONES[Math.min(i, STAR_CLIMB_SEMITONES.length - 1)] });
      const host = starsRef.current?.closest(".scene")?.querySelector<HTMLElement>(".celebration");
      const star = starsRef.current?.children[i]?.getBoundingClientRect(), box = host?.getBoundingClientRect();
      if (star && box) fireParty(host, { kind: "land", x: star.left + star.width / 2 - box.left, y: star.top + star.height / 2 - box.top });
    }, STAR_POP_START_MS + i * STAR_POP_GAP_MS + 160));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <SceneDialog className="complete" ariaLabel={g.complete.dialogAria} labelledBy="complete-title" modal={!store.demo}
      onEscape={hasStay ? onStay : store.demo ? undefined : () => store.goToMap(scene.slug)}>
      <div className="complete__card">
        <div className="complete__stamp" aria-hidden>
          {g.complete.stamp}
        </div>
        <h2 id="complete-title" className="complete__title">{store.demo ? tf(g.complete.demoFound, { name: store.config.child.name }) : store.replay ? g.replay.complete : scene.celebration.completeText}</h2>
        {(
          <div className="complete__stars">
            <StarTray ref={starsRef} lit={stars} total={stars} size={stars > 3 ? "md" : "lg"} celebrate label={tf(g.stars.tray, { earned: stars, total: stars })} />
            <p className="complete__stars-text">{tf(g.complete.goldStars, { n: stars })}</p>
          </div>
        )}
        <div className="complete__place">
          <div className="complete__place-emblem" aria-hidden="true"><DestinationSticker place={scene.slug} /></div>
          <p className="complete__place-name">{scene.name}</p>
        </div>
        {store.demo || store.replay ? null : (
        <div className="complete__loot">
          <span className="complete__icon" aria-hidden>
            <Icon name="star" />
          </span>
          <span>{tf(g.complete.loot, { item: scene.collectible.name })}</span>
          {hintsUsed === 0 ? <span className="fm-badge fm-badge--leaf">{g.complete.eagle}</span> : null}
          {bonusFound ? <span className="fm-badge fm-badge--sea">{g.complete.zik}</span> : null}
        </div>
        )}
        <div className={`complete__actions${hasStay ? " complete__actions--stay" : ""}${primaryReturnsToMap ? " complete__actions--map-primary" : ""}`}>
          {store.demo ? null : allDone && store.round?.active ? (
            <button type="button" className="fm-btn fm-btn--lg" onClick={() => store.goToMap(scene.slug)}>{g.replay.roundFinished}</button>
          ) : allDone && !store.gameDone() ? (
            // This journey is finished but the game is not: the next choice is
            // which world to go to, not which board.
            <button type="button" className="fm-btn fm-btn--lg" onClick={store.goToWorlds}>
              {g.hub.back}
              <span className="fm-btn__arrow" aria-hidden>
                ➜
              </span>
            </button>
          ) : allDone ? (
            <button type="button" className="fm-btn fm-btn--lg" onClick={store.openPassport}>
              {g.complete.bag}
            </button>
          ) : (
            <button type="button" className="fm-btn fm-btn--lg" onClick={() => next && store.openScene(next)}>
              {g.complete.next}
              <span className="fm-btn__arrow" aria-hidden>
                ➜
              </span>
            </button>
          )}
          {store.demo ? (
            <button type="button" className="fm-btn fm-btn--lg" onClick={() => store.replayScene()}>
              {g.complete.again}
            </button>
          ) : null}
          {hasStay ? (
            <button type="button" className="fm-btn fm-btn--secondary fm-btn--lg" onClick={onStay}>
              {remaining === 1 ? g.collection.keepMoreOne : tf(g.collection.keepMore, { n: remaining })}
            </button>
          ) : null}
          {store.demo ? null : (
            <div className="complete__tools">
              {!primaryReturnsToMap ? <button type="button" className="scene__btn complete__map" onClick={() => store.goToMap(scene.slug)} aria-label={g.scene.backToMap} title={g.scene.backToMap}>
                <ToolIcon name="map" />
              </button> : null}
              <button type="button" className="scene__btn complete__replay" onClick={() => store.replayScene()} aria-label={tf(g.replay.boardAria, { place: scene.name })} title={g.complete.again}>
                <ToolIcon name="replay" />
              </button>
            </div>
          )}
        </div>
      </div>
    </SceneDialog>
  );
}
