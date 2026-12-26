"use client";

import { create } from "zustand";
import { gameWorlds, scenesOfWorld, worldOfScene, type GameConfig, type PlayWorld, type SceneConfig } from "@/domain/game/config";
import { createMissionState, missionReducer, sceneSummary, type MissionAction, type MissionCopy, type MissionState } from "@/domain/game/mission";
import { planScenePlay } from "@/domain/game/replay";
import { adoptFinds, collectibles, completedScenes, emptyProgress, recordSceneCompleted, recordFindAny, sceneCanAdvance, sceneFoundIds, sceneIsComplete, sceneIsPlayable, sceneProgress, type GameProgress } from "@/domain/game/progress";
import { loadProgress as loadStoredProgress, saveProgress as saveStoredProgress } from "../engine/progress-storage";
import { gameRoute, newRound, roundCanOpen, searchProgress, type PlayRound } from "@/domain/game/round";
import { loadRound as loadStoredRound, saveRound as saveStoredRound } from "../engine/round-storage";
import type { AdventureBook } from "@/domain/adventure/book-schema";
import { AdventureError } from "@/domain/adventure/compose";
import { emptyAdventureProgress, readAdventureProgress, recordAdventureEvent, type AdventureEvent, type AdventureProgress } from "@/domain/adventure/progress";
import { loadAlbum as loadStoredAlbum, saveAlbum as saveStoredAlbum, type AlbumStatus } from "../engine/album-storage";
import { AlbumSync, type AlbumSyncState } from "../engine/album-sync";
import { Telemetry } from "../engine/telemetry";
import { sounds } from "../audio/sounds";

/** `worlds` is the hub between journeys; a one-world game never shows it. */
export type Screen = "gift" | "worlds" | "map" | "scene" | "passport";

/** Language-specific strings the pure reducer needs (see MissionCopy). */
export interface ReducerCopy {
  wrongTarget: string;
  wrongTargetNoItem: string;
  bonus: string;
  fallbackSuccess: string;
}

export interface PlayStore {
  config: GameConfig;
  /** An independent friend keeps every browser cache apart from the family and other participants. */
  storageScope?: string;
  boardReady(slug: string): void;
  progress: GameProgress;
  screen: Screen;
  sceneSlug: string | null;
  mission: MissionState | null;
  /** The open board's practice collection. Separate from the earned album. */
  replay: { discoveryIds: string[] } | null;
  /** A resumable new search, kept separately from all earned achievements. */
  round: PlayRound | null;
  roundSaved: boolean;
  /** Remount all choreography on every entry, including same-layout replays. */
  visitId: number;
  muted: boolean;
  demo: boolean;
  telemetry: Telemetry;

  /** The journey the player is standing in. Never null: a game has at least one. */
  worldSlug: string;

  /**
   * The album (discoveries, postcards): only for a game that carries a book,
   * and only after hydrate(). A guest keeps it in this browser; the owner's
   * session also sends every find to the family account (see album-sync).
   */
  album: AdventureProgress | null;
  albumMode: "none" | "guest" | "owner";
  /**
   * Where the album stands: honest, never "saved" ahead of the server.
   * `unreadable` = this browser's copy would not read; `unsaved` = this browser
   * would not write, so the album lives for this sitting only (for the owner,
   * only until the account has it).
   */
  albumState: AlbumStatus;

  scene(): SceneConfig | null;
  /** The current world's map, or null for a config composed before worlds. */
  world(): PlayWorld | null;
  /** The boards of the current world that this game contains. */
  worldScenes(): SceneConfig[];
  /** Load saved progress from this browser (after mount — the first render must match the server). */
  hydrate(): void;
  reveal(): void;
  /** The board the marker should walk away from, once. */
  travelFrom: string | null;
  /** A place to open as soon as the marker has walked to it ("Next place" after a finished board). */
  continueTo: string | null;
  goToMap(travelFrom?: string | null, worldSlug?: string, continueTo?: string | null): void;
  /** The hub. Only meaningful when the game spans more than one world. */
  goToWorlds(): void;
  endTravel(): void;
  openScene(slug: string, options?: { replay?: boolean }): void;
  dispatch(action: MissionAction): void;
  completeScene(): void;
  replayScene(slug?: string): void;
  startRound(startScene?: string): void;
  resumeRound(): void;
  pauseRound(): void;
  nextScene(): string | null;
  /** Every board of the current journey is done. */
  worldDone(): boolean;
  /** Every board of every journey is done. */
  gameDone(): boolean;
  openPassport(): void;
  toggleMute(): void;
  /** The book's board for the open scene, if this game has one. */
  albumBoard(): AdventureBook["boards"][number] | null;
  /** A tap on a discovery. "collected" the first time, "again" after that, "none" when there is nothing to collect. */
  collectDiscovery(discoveryId: string): "collected" | "again" | "none";
  /** Stop talking to the account (unmount). */
  stopAlbumSync(): void;
}

function missionCopy(scene: SceneConfig, copy: ReducerCopy): MissionCopy {
  return {
    successByTarget: Object.fromEntries(scene.targets.map((t) => [t.id, t.success])),
    itemByTarget: Object.fromEntries(scene.targets.map((t) => [t.id, t.item])),
    ...copy,
  };
}

export interface PlayStoreOptions {
  storageScope?: string;
  friendParticipantId?: string;
  onBoardReady?: (slug: string) => void;
  playToken?: string;
  demo?: boolean;
  skipGift?: boolean;
  /** Isolate private review from the real game's persisted progress/telemetry. */
  readOnlyPreview?: boolean;
  autoStartScene?: string;
  /** Landing demo: only the first (easiest) mission of a scene. */
  singleMission?: boolean;
  /**
   * The viewer is the game's owner (decided by the page from the session, never
   * by the browser): the album is also kept in the family account. A shared
   * player link never sets this.
   */
  albumOwner?: boolean;
  /**
   * The owner's album as the page read it from the account (finds and discoveries; the book is the config's).
   * The map then opens with the child where they really are, instead of where this browser last saw them and
   * then walking them across the map when the account answers. The account is still read again.
   */
  initialAlbum?: Pick<AdventureProgress, "finds" | "discoveries">;
  copy: ReducerCopy;
}

export function createPlayStore(config: GameConfig, opts: PlayStoreOptions) {
  const demo = Boolean(opts.demo);
  const persist = !demo && !opts.readOnlyPreview;
  const telemetry = new Telemetry(config.gameId, persist && !opts.friendParticipantId, opts.playToken);
  const loadProgress = (gameId: string) => loadStoredProgress(gameId, opts.storageScope);
  const saveProgress = (progress: GameProgress) => saveStoredProgress(progress, opts.storageScope);
  const loadRound = (game: GameConfig) => loadStoredRound(game, opts.storageScope);
  const saveRound = (round: PlayRound) => saveStoredRound(round, opts.storageScope);
  const loadAlbum = (gameId: string, book: AdventureBook) => loadStoredAlbum(gameId, book, opts.storageScope);
  const saveAlbum = (album: AdventureProgress) => saveStoredAlbum(album, opts.storageScope);
  // Demo plays the same collection rules in memory, never in the account or storage.
  const book = persist || demo ? config.adventure ?? null : null;
  // The account's album as the page read it (owner only). Invalid or foreign content is simply not used.
  const seededAlbum = (() => {
    if ((!opts.albumOwner && !opts.friendParticipantId) || !opts.initialAlbum || !book || !persist) return null;
    try { return readAdventureProgress({ ...emptyAdventureProgress(config.gameId, book), finds: opts.initialAlbum.finds, discoveries: opts.initialAlbum.discoveries }, config.gameId, book); }
    catch { return null; }
  })();
  // Friends restore server finds even when a historical find-any game has no passport book.
  const friendFinds = persist && opts.friendParticipantId ? opts.initialAlbum?.finds ?? [] : [];
  // Never touch localStorage here: the store is created during render, on the
  // server too. Saved progress arrives via hydrate() after mount. The owner's
  // account album is the one exception: it came with the page, so the server and
  // the browser draw the same first map (a fixed date keeps the two identical;
  // hydrate() replaces this state before anything is saved).
  const initialProgress: GameProgress = demo ? { v: 1, gameId: config.gameId, revealed: true, scenes: {} }
    : opts.readOnlyPreview && opts.initialAlbum ? adoptFinds(emptyProgress(config.gameId), config, opts.initialAlbum.finds, new Date(0)).progress
    : seededAlbum || friendFinds.length ? adoptFinds(emptyProgress(config.gameId), config, seededAlbum?.finds ?? friendFinds, new Date(0)).progress : emptyProgress(config.gameId);
  const demoScene = demo ? config.scenes[0]?.slug : undefined;
  // A passport deep link may need account progress before its board unlocks.
  // This is a one-shot intent, cancelled as soon as the player navigates.
  let requestedScene = persist ? opts.autoStartScene : undefined;
  let albumSync: AlbumSync | null = null;
  let stopMuteSync: (() => void) | null = null;
  let audioHydrated = false;
  // The three things the player is told about the album, kept apart: what the
  // account says, whether this browser could read its copy, whether it could write.
  let syncState: AlbumSyncState = "idle";
  let unreadable = false;
  let kept = true;
  const albumStatus = (): AlbumStatus => {
    if (unreadable) return "unreadable";
    // A browser that cannot keep the album has nothing to fall back on, unless the account already has it.
    if (!kept && (!opts.albumOwner || syncState !== "saved")) return "unsaved";
    return syncState;
  };

  /** Record one album event: once in the domain, once in this browser, once to the account. */
  const recordAlbum = (set: (partial: Partial<PlayStore>) => void, get: () => PlayStore, event: AdventureEvent, earnedInRound = false): boolean => {
    const album = get().album;
    // A replayed find is not a new star, unless the earned journey never had that place complete.
    if (!album || !book || get().replay && event.kind === "target-found" && !earnedInRound) return false;
    let result: ReturnType<typeof recordAdventureEvent>;
    try {
      result = recordAdventureEvent(album, config.gameId, book, event);
    } catch (error) {
      // A board or item the book does not know is not a find; the game goes on.
      if (error instanceof AdventureError) return false;
      throw error;
    }
    if (!result.changed) return false;
    if (persist) kept = saveAlbum(result.progress);
    set({ album: result.progress, albumState: albumStatus() });
    albumSync?.push(event);
    return true;
  };

  const sameEvent = (a: AdventureEvent, b: AdventureEvent): boolean =>
    a.kind === b.kind && a.boardSlug === b.boardSlug && (a.kind === "target-found" ? a.targetId === (b as Extract<AdventureEvent, { kind: "target-found" }>).targetId : a.discoveryId === (b as Extract<AdventureEvent, { kind: "discovery-found" }>).discoveryId);
  /** What one album has that another lacks, as the events that would add it. */
  const missingEvents = (from: AdventureProgress, to: AdventureProgress): AdventureEvent[] => [
    ...from.finds
      .filter((f) => !to.finds.some((t) => t.boardSlug === f.boardSlug && t.targetId === f.targetId))
      .map((f): AdventureEvent => ({ kind: "target-found", boardSlug: f.boardSlug, targetId: f.targetId, variant: f.variant })),
    ...from.discoveries
      .filter((d) => !to.discoveries.some((t) => t.boardSlug === d.boardSlug && t.discoveryId === d.discoveryId))
      .map((d): AdventureEvent => ({ kind: "discovery-found", boardSlug: d.boardSlug, discoveryId: d.discoveryId })),
  ];

  const store = create<PlayStore>((set, get) => ({
    config,
    storageScope: opts.storageScope,
    boardReady(slug) { if (get().sceneSlug === slug) opts.onBoardReady?.(slug); },
    progress: initialProgress,
    screen: demo || opts.skipGift ? "map" : "gift",
    worldSlug: gameWorlds(config)[0]?.slug ?? "",
    sceneSlug: null,
    mission: null,
    replay: null,
    round: null,
    roundSaved: true,
    visitId: 0,
    travelFrom: null,
    continueTo: null,
    muted: false,
    demo,
    telemetry,
    album: demo && book ? emptyAdventureProgress(config.gameId, book) : seededAlbum,
    albumMode: book && persist ? (opts.albumOwner ? "owner" : "guest") : "none",
    albumState: "idle",

    world() {
      const worlds = gameWorlds(get().config);
      return worlds.find((w) => w.slug === get().worldSlug) ?? worlds[0] ?? null;
    },

    worldScenes() {
      const world = get().world();
      return world ? scenesOfWorld(get().config, world.slug) : get().config.scenes;
    },

    scene() {
      const slug = get().sceneSlug;
      return slug ? (get().config.scenes.find((s) => s.slug === slug) ?? null) : null;
    },

    hydrate() {
      const audio = sounds();
      set({ muted: audio.restoreMutePreference() });
      stopMuteSync ??= audio.subscribeMuted(muted => set({ muted }));
      audioHydrated = true;
      const bootScene = get().scene();
      if (bootScene) { audio.setScene(bootScene.slug); audio.startAmbient(bootScene.sounds.ambient); }
      if (!persist) return;
      const localProgress = loadProgress(config.gameId);
      const progress = opts.friendParticipantId ? adoptFinds(localProgress, config, friendFinds).progress : localProgress;
      if (opts.friendParticipantId) saveProgress(progress);
      const round = loadRound(config);
      const { screen } = get();
      // Back to the world the player was in, not the first one. A three-world
      // game used to reopen on world one's map whatever had just been finished
      // in world three; and a returning player who never picked a world gets
      // the hub, where the choice is.
      const worlds = gameWorlds(config);
      const roundWorld = round?.active && round.progress.lastScene ? worldOfScene(config, round.progress.lastScene)?.slug : null;
      const remembered = roundWorld ?? (progress.lastWorld && worlds.some((w) => w.slug === progress.lastWorld) ? progress.lastWorld : null);
      const landing = remembered ? "map" : worlds.length > 1 ? "worlds" : "map";
      set({ progress, round, screen: screen === "gift" && (progress.revealed || round) ? landing : screen, ...(remembered ? { worldSlug: remembered } : {}) });
      // A returning player lands on the map, where the child already stands at the next place and one big
      // button continues it (per Guy, 2026-10-01: jumping straight back into the last board made opening the
      // game from the family area feel like a wrong turn). Only an explicit request (?board=) opens a board.
      const openRequested = () => {
        const requested = config.scenes.find(scene => scene.slug === requestedScene);
        const round = get().round?.active ? get().round : null;
        if (requested && (round ? roundCanOpen(round, config, requested.slug) : sceneIsPlayable(get().progress, config, requested))) get().openScene(requested.slug);
      };
      openRequested();
      if (!book) { requestedScene = undefined; return; }
      // This browser's album first (the whole truth for a guest, a cache for the
      // owner), then, for the owner only, the account's copy replaces it.
      const loaded = loadAlbum(config.gameId, book);
      unreadable = !loaded.ok;
      if (loaded.ok) set({ album: loaded.progress, albumState: albumStatus() });
      else set({ album: null, albumState: albumStatus() });
      if (opts.friendParticipantId && seededAlbum) {
        let merged = loaded.ok ? loaded.progress : seededAlbum;
        for (const event of missingEvents(seededAlbum, merged)) merged = recordAdventureEvent(merged, config.gameId, book, event).progress;
        kept = saveAlbum(merged);
        const adopted = adoptFinds(get().progress, config, merged.finds);
        saveProgress(adopted.progress);
        set({ album: merged, progress: adopted.progress, albumState: albumStatus() });
        openRequested();
        requestedScene = undefined;
      }
      if (opts.albumOwner) {
        albumSync?.stop();
        // The account's copy is the truth, but nothing this browser found is
        // dropped: a guest's play before signing in, or finds made offline,
        // are sent to the account (each recorded once there) and shown
        // meanwhile on top of the account's copy.
        const adoptAccount = (server: AdventureProgress) => {
          const local = get().album;
          const waiting = sync.pendingEvents();
          const owed = local ? missingEvents(local, server).filter((e) => !waiting.some((w) => sameEvent(w, e))) : [];
          for (const event of owed) sync.push(event);
          let merged = server;
          for (const event of sync.pendingEvents()) {
            try {
              merged = recordAdventureEvent(merged, config.gameId, book, event).progress;
            } catch {
              // The account will refuse it too; nothing to show.
            }
          }
          kept = saveAlbum(merged);
          unreadable = false;
          set({ album: merged, albumState: albumStatus() });
          // The game itself agrees with the album: finds the account knows from
          // another device become this browser's found children, stars and open
          // places. A board that is open meanwhile takes them into its live
          // mission (never reopened: that put the board back into its intro
          // with nothing to start it again).
          const adopted = adoptFinds(get().progress, config, merged.finds);
          if (adopted.changed) {
            saveProgress(adopted.progress);
            set({ progress: adopted.progress });
            const { mission, sceneSlug } = get();
            if (mission && sceneSlug && !get().replay) {
              const records = sceneProgress(adopted.progress, sceneSlug).foundRecords ?? {};
              const found = Object.fromEntries(Object.entries(records).filter(([id]) => !mission.found[id]));
              if (Object.keys(found).length) get().dispatch({ type: "ADOPT_FOUND", found, now: Date.now() });
            }
          }
          openRequested();
          // A locked or invalid link stays on the map, never bypasses gates,
          // and must not unexpectedly reopen after a later completion.
          requestedScene = undefined;
        };
        const sync = new AlbumSync({
          gameId: config.gameId,
          onState: (state) => { syncState = state; set({ albumState: albumStatus() }); },
          onProgress: adoptAccount,
        });
        albumSync = sync;
        // The copy that came with the page first, so nothing moves on the map while the account is read again.
        if (seededAlbum) adoptAccount(seededAlbum);
        void sync.load();
      }
    },

    reveal() {
      if (demo) return;
      sounds().unlock();
      sounds().play("fanfare");
      const progress = { ...get().progress, revealed: true, openedAt: get().progress.openedAt ?? new Date().toISOString() };
      if (persist) saveProgress(progress);
      // More than one journey means the first choice is which one.
      set({ progress, screen: gameWorlds(get().config).length > 1 ? "worlds" : "map" });
    },

    /**
     * Back to the map. `travelFrom` asks the map to walk the marker from the
     * board just finished to the next one — presentation only: the progress it
     * animates was already saved by completeScene().
     */
    goToMap(travelFrom = null, worldSlug, continueTo = null) {
      if (demo) return;
      requestedScene = undefined;
      sounds().stopAmbient();
      // Only a board slug can be walked from; a click event handed in by a button is not one.
      const from = typeof travelFrom === "string" ? travelFrom : null;
      set({ screen: "map", sceneSlug: null, mission: null, replay: null, travelFrom: from, continueTo: from ? continueTo : null, ...(worldSlug ? { worldSlug } : {}) });
      if (worldSlug && persist) {
        if (get().round?.active) {
          const round = { ...get().round!, progress: { ...get().round!.progress, lastWorld: worldSlug } };
          set({ round, roundSaved: saveRound(round) });
          return;
        }
        const progress = { ...get().progress, lastWorld: worldSlug };
        saveProgress(progress);
        set({ progress });
      }
    },

    goToWorlds() {
      if (demo) return;
      if (gameWorlds(get().config).length < 2) { get().goToMap(); return; }
      requestedScene = undefined;
      sounds().stopAmbient();
      set({ screen: "worlds", sceneSlug: null, mission: null, replay: null, travelFrom: null, continueTo: null });
    },

    endTravel() {
      const next = get().continueTo;
      if (get().travelFrom || next) set({ travelFrom: null, continueTo: null });
      // The walk was the way to the next place: now open it.
      if (next && get().screen === "map") get().openScene(next);
    },

    openScene(slug, options) {
      requestedScene = undefined;
      if (demo && slug !== demoScene) return;
      const scene = get().config.scenes.find((s) => s.slug === slug);
      if (!scene) return;
      const round = get().round?.active ? get().round : null;
      if (!opts.readOnlyPreview && !demo && !(round ? roundCanOpen(round, config, slug) : sceneIsPlayable(get().progress, config, scene))) return;
      // A replay is an explicit visit, not a reset or a way to unlock a board.
      if (options?.replay && !demo && !round && !sceneIsComplete(get().progress, scene)) return;
      // Demo/preview boot also enters a scene during render. Only the mounted
      // game may request unlock; first audio still comes from its gesture.
      if (audioHydrated) sounds().unlock();
      const playingProgress = searchProgress(get().round, get().progress);
      const history = sceneProgress(playingProgress, slug);
      let plan = planScenePlay(scene, { plays: history.plays, lastVariants: history.lastVariants, lastOrder: history.lastOrder }, get().config.gameId);
      const free = scene.playMode === "find-any" && !opts.singleMission;
      // Legacy sequential boards already reopen as a new play. Keep that UX,
      // but make their repeat rewards ephemeral too.
      const replaying = !!round || !!options?.replay || (!free && sceneIsComplete(get().progress, scene));
      const savedIds = free && (!replaying || round) ? sceneFoundIds(playingProgress, scene) : [];
      // Returning to a five-hide board resumes its exact layout, not a shuffled replay.
      if (free && history.sceneVersion === scene.version && history.lastOrder.length === scene.targets.length && new Set(history.lastOrder).size === scene.targets.length && history.lastOrder.every(id => scene.targets.some(target => target.id === id))) {
        plan = { ...plan, playIndex: 0, order: history.lastOrder, variants: Object.fromEntries(scene.targets.map(target => [target.id, history.lastVariants[target.id] ?? "A"])) };
      }
      if (opts.singleMission) plan = { ...plan, order: plan.order.slice(0, 1) };
      const mission = createMissionState(slug, plan, { ...(free ? { playMode: "find-any" as const, findsRequiredToAdvance: scene.findsRequiredToAdvance } : {}),
        found: Object.fromEntries((free ? savedIds : round ? sceneFoundIds(playingProgress, scene) : []).map(id => [id, history.foundRecords?.[id] ?? { hintsUsed: 0, misses: 0, elapsedMs: 0 }])) });
      telemetry.track({ eventType: history.plays > 0 ? "game_replayed" : "scene_started", sceneSlug: slug });
      if (history.plays > 0) telemetry.track({ eventType: "scene_started", sceneSlug: slug });
      if (audioHydrated) { sounds().setScene(scene.slug); sounds().startAmbient(scene.sounds.ambient); }
      // A board carries its own world, so entering one from the hub, a link or
      // the passport lands the player on the right map when they come back.
      const world = worldOfScene(get().config, slug);
      set({ screen: "scene", sceneSlug: slug, mission, replay: replaying ? { discoveryIds: round?.discoveries[slug] ?? [] } : null, visitId: get().visitId + 1, travelFrom: null, continueTo: null, ...(world ? { worldSlug: world.slug } : {}) });
      if (round) {
        const updated = { ...round, progress: { ...round.progress, lastScene: slug, ...(world ? { lastWorld: world.slug } : {}) } };
        set({ round: updated, roundSaved: !persist || saveRound(updated) });
      }
      if (!replaying && ((world && persist) || free)) {
        const progress = { ...get().progress, ...(world ? { lastWorld: world.slug } : {}), lastScene: slug };
        if (persist) saveProgress(progress);
        set({ progress });
      }
    },

    dispatch(action) {
      const { mission } = get();
      const scene = get().scene();
      if (!mission || !scene) return;
      // Account synchronisation may update earned progress, never this round.
      if (get().replay && action.type === "ADOPT_FOUND") return;
      const next = missionReducer(mission, action, missionCopy(scene, opts.copy));
      if (next === mission) return;
      // Schedule accepted tap feedback before local persistence, subscribers
      // or the next React commit. Audio is optional: a failed browser audio
      // device must never prevent a find from being recorded.
      if (next.lastFeedback && next.lastFeedback !== mission.lastFeedback) {
        try {
          switch (next.lastFeedback.kind) {
            case "hit": sounds().play("success"); break;
            case "wrongTarget": sounds().play("boing"); break;
            case "miss": sounds().play("pop"); break;
            case "bonus":
            case "hint": sounds().play("twinkle"); break;
            case "ambient": {
              const id = next.lastFeedback.ambientId;
              sounds().play(scene.ambient.find(a => a.id === id)?.sound ?? "tap");
              break;
            }
          }
        } catch { /* Keep progress and interaction working without audio. */ }
      }
      if (action.type === "TAP_TARGET" && next.lastFeedback?.kind === "hit") {
        if (get().round?.active) {
          const round = get().round!;
          const roundScenes = config.scenes.filter(s => round.route.includes(s.slug));
          // Persist every distinct hit before its animation, including partial boards.
          const updated = { ...round, progress: recordFindAny(round.progress, scene, next, roundScenes) };
          set({ round: updated, roundSaved: !persist || saveRound(updated) });
        }
        // A round never takes anything away from the earned journey, but a hiding place the child has never found
        // is a real find wherever it happens. "Play again" from a finished place walks on into places the earned
        // journey has not reached; their finds used to stay in the round only, so the passport kept them empty
        // after the child had found every one (Guy, 2026-12-11, Bar's game).
        const earned = scene.playMode === "find-any" && (!get().replay || !sceneIsComplete(get().progress, scene));
        if (earned) telemetry.track({ eventType: "target_found", sceneSlug: scene.slug, targetId: action.targetId, hintsUsed: mission.hintLevel });
        if (earned) {
          const before = get().progress;
          const saved = sceneProgress(before, scene.slug);
          // The earned board keeps what it had and gains this round's finds.
          const merged = get().replay ? { ...next, found: { ...Object.fromEntries(sceneFoundIds(before, scene).map(id => [id, saved.foundRecords?.[id] ?? { hintsUsed: 0, misses: 0, elapsedMs: 0 }])), ...next.found } } : next;
          const progress = recordFindAny(before, scene, merged, config.scenes);
          if (persist) saveProgress(progress);
          if (!sceneCanAdvance(before, scene) && sceneCanAdvance(progress, scene)) telemetry.track({ eventType: "scene_unlocked", sceneSlug: scene.slug });
          if (!sceneIsComplete(before, scene) && sceneIsComplete(progress, scene)) telemetry.track({ eventType: "scene_completed", sceneSlug: scene.slug, hintsUsed: sceneSummary(next).hintsUsed });
          if (!before.journeyFinishedAt && progress.journeyFinishedAt) telemetry.track({ eventType: "journey_finished" });
          if (!before.completedAt && progress.completedAt) telemetry.track({ eventType: "game_completed" });
          set({ progress });
          // The album remembers the find with the variant that was on the board.
          recordAlbum(set, get, { kind: "target-found", boardSlug: scene.slug, targetId: action.targetId, variant: next.plan.variants[action.targetId] ?? "A" }, true);
        }
      }
      if (action.type === "REQUEST_HINT" && next.hintLevel !== mission.hintLevel) {
        telemetry.track({ eventType: "hint_used", sceneSlug: scene.slug, hintsUsed: next.hintLevel });
      }
      set({ mission: next });
    },

    completeScene() {
      const { mission, progress, config } = get();
      const scene = get().scene();
      if (!mission || !scene || get().replay) return;
      // Five-hide rewards are already durably recorded with the fifth hit.
      if (scene.playMode === "find-any") return;
      const summary = sceneSummary(mission);
      const next = recordSceneCompleted(progress, scene.slug, { variants: mission.plan.variants, order: mission.plan.order, noHints: summary.noHints, bonusFound: summary.bonusFound }, config.scenes.length);
      if (persist) saveProgress(next);
      telemetry.track({ eventType: "scene_completed", sceneSlug: scene.slug, hintsUsed: summary.hintsUsed });
      if (completedScenes(next) >= config.scenes.length && !progress.completedAt) telemetry.track({ eventType: "game_completed" });
      set({ progress: next });
    },

    replayScene(slug = get().sceneSlug ?? undefined) {
      if (!slug) return;
      const scene = config.scenes.find(s => s.slug === slug);
      if (!scene || (!demo && !sceneIsComplete(searchProgress(get().round, get().progress), scene))) return;
      if (demo || opts.readOnlyPreview) { get().openScene(slug, { replay: true }); return; }
      if (get().round?.active) {
        const round = get().round!;
        const { [slug]: _previous, ...scenes } = round.progress.scenes;
        const { [slug]: _discoveries, ...discoveries } = round.discoveries;
        const updated = { ...round, progress: { ...round.progress, scenes, completedAt: undefined, journeyFinishedAt: undefined }, discoveries };
        set({ round: updated, roundSaved: !persist || saveRound(updated) });
        get().openScene(slug);
        return;
      }
      // A finished board starts a new search here, then continues along the route.
      get().startRound(slug);
    },

    startRound(startScene = gameRoute(config)[0]) {
      if (demo || opts.readOnlyPreview) return;
      const round = newRound(config, startScene);
      if (!round) return;
      set({ round, roundSaved: saveRound(round) });
      get().openScene(round.route[0]!);
    },

    resumeRound() {
      const saved = get().round;
      if (!saved || demo || opts.readOnlyPreview) return;
      const round = { ...saved, active: true };
      set({ round, roundSaved: saveRound(round) });
      get().openScene(round.progress.lastScene ?? round.route[0]!);
    },

    pauseRound() {
      const saved = get().round;
      if (!saved) return;
      const round = { ...saved, active: false };
      set({ round, roundSaved: !persist || saveRound(round), worldSlug: get().progress.lastWorld ?? gameWorlds(config)[0]?.slug ?? "" });
      get().goToMap();
    },

    nextScene() {
      if (demo) return null;
      const { progress, sceneSlug } = get();
      const round = get().round?.active ? get().round : null;
      if (round) {
        const index = sceneSlug ? round.route.indexOf(sceneSlug) : -1;
        const current = get().scene();
        return current && sceneCanAdvance(round.progress, current) ? round.route[index + 1] ?? null : null;
      }
      // Within this journey only. Wrapping across the whole game sent a child
      // straight from the last board of one world to the first of the next,
      // with no moment of having finished anything and never passing the hub.
      const order = get().worldScenes().map((s) => s.slug);
      const idx = sceneSlug ? order.indexOf(sceneSlug) : -1;
      // next not-yet-completed scene after the current one, wrapping around
      for (let i = 1; i <= order.length; i++) {
        const slug = order[(idx + i) % order.length];
        const scene = get().config.scenes.find(item => item.slug === slug);
        if (scene && !sceneCanAdvance(progress, scene) && sceneIsPlayable(progress, get().config, scene)) return scene.slug;
      }
      return null;
    },

    worldDone() {
      const progress = searchProgress(get().round, get().progress);
      const mine = get().worldScenes().filter(s => !get().round?.active || get().round!.route.includes(s.slug));
      return mine.length > 0 && mine.every((s) => sceneCanAdvance(progress, s));
    },

    gameDone() {
      const { config, round } = get(), progress = searchProgress(round, get().progress);
      return config.scenes.filter(s => !round?.active || round.route.includes(s.slug)).every((s) => sceneCanAdvance(progress, s));
    },

    openPassport() {
      if (demo) return;
      requestedScene = undefined;
      sounds().stopAmbient();
      set({ screen: "passport", sceneSlug: null, mission: null, replay: null, travelFrom: null, continueTo: null });
    },

    toggleMute() {
      const muted = !sounds().muted;
      sounds().setMuted(muted);
      if (!muted) { sounds().unlock(); sounds().play("tap"); }
      set({ muted });
    },

    albumBoard() {
      const slug = get().sceneSlug;
      return (slug && book?.boards.find((b) => b.boardSlug === slug)) || null;
    },

    collectDiscovery(discoveryId) {
      const board = get().albumBoard();
      if (!board || !board.discoveries.some((d) => d.id === discoveryId) || !get().album) return "none";
      const replay = get().replay;
      if (replay) {
        if (replay.discoveryIds.includes(discoveryId)) return "again";
        set({ replay: { discoveryIds: [...replay.discoveryIds, discoveryId] } });
        if (get().round?.active) {
          const round = get().round!, updated = { ...round, discoveries: { ...round.discoveries, [board.boardSlug]: [...replay.discoveryIds, discoveryId] } };
          set({ round: updated, roundSaved: !persist || saveRound(updated) });
        }
        recordAlbum(set, get, { kind: "discovery-found", boardSlug: board.boardSlug, discoveryId });
        return "collected";
      }
      return recordAlbum(set, get, { kind: "discovery-found", boardSlug: board.boardSlug, discoveryId }) ? "collected" : "again";
    },

    stopAlbumSync() {
      albumSync?.stop();
      albumSync = null;
      stopMuteSync?.();
      stopMuteSync = null;
    },
  }));

  if (demoScene) store.getState().openScene(demoScene);
  else if (opts.autoStartScene && !persist) store.getState().openScene(opts.autoStartScene);
  return store;
}

export type PlayStoreApi = ReturnType<typeof createPlayStore>;

export { collectibles, completedScenes };
