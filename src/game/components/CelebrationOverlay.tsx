"use client";

import { useEffect, useRef } from "react";
import { fireParty } from "../engine/party-launch";
import type { Burst } from "../engine/party";

/**
 * One burst of the party engine (engine/party.ts), thrown as this appears: the parcel opening, the passport stamp
 * landing. The picture itself keeps one box for all its bursts (see ScenePlayer).
 *
 * `from` names what it bursts out of, by class, inside the same card; without one it comes from the middle.
 */
export function CelebrationOverlay({ kind, flavour, from }: Pick<Burst, "kind" | "flavour"> & { from?: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = host.current?.getBoundingClientRect(), source = from ? host.current?.parentElement?.querySelector(from)?.getBoundingClientRect() : null;
    fireParty(host.current, { kind, flavour, ...(box && source ? { x: source.left + source.width / 2 - box.left, y: source.top + source.height / 2 - box.top } : null) });
    // One burst per appearance, whatever the card re-renders for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={host} className="celebration" aria-hidden />;
}
