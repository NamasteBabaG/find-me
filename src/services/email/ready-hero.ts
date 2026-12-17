import { worldOfBoard } from "../../../content/worlds";
import type { Locale } from "@/i18n";

/** Public brand illustration shared by every world and search level. */
export const READY_MAIL_BANNER = "/email/cloud-flight.jpg";

export interface ReadyMailHero {
  /** Absolute address on this site; mail clients cannot resolve a relative one. */
  src: string;
  /** The world's own name, shown as live text above the title. */
  worldTitle: string;
  /** The world's light colour: behind the picture while it loads or is blocked, and behind the name. */
  tint: string;
}

const HEX = /^#[0-9A-Fa-f]{6}$/;

/** Keep decoration optional so a missing catalogue entry cannot block delivery. */
export function readyMailHero(appUrl: string, scenes: readonly { sceneSlug: string; sceneVersion: number }[], locale: Locale): ReadyMailHero | null {
  try {
    const world = scenes.map(scene => worldOfBoard(scene.sceneSlug)).find(Boolean);
    if (!world) return null;
    const sky = world.map.palette.sky;
    return {
      src: new URL(READY_MAIL_BANNER, appUrl).toString(),
      worldTitle: world.name[locale],
      tint: sky && HEX.test(sky) ? sky : "#F3ECDD",
    };
  } catch {
    return null;
  }
}
