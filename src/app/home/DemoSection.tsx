"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { GameConfig } from "@/domain/game/config";
import { useI18n } from "@/i18n/client";
import { Reveal } from "./Reveal";
import { SkyClouds } from "@/ui/SkyClouds";

function DemoSkeleton() {
  return <div className="fm-skeleton" style={{ position: "absolute", inset: 0 }} aria-hidden />;
}

const GameShell = dynamic(() => import("@/game/components/GameShell").then((m) => m.GameShell), {
  ssr: false,
  loading: DemoSkeleton,
});

/**
 * Keep the player, its display image and the first hide off the initial page load.
 * Start within a screen of the frame so jumping to #demo brings it in at once.
 */
function useNearViewport<T extends Element>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setNear(true); observer.disconnect(); }
    }, { rootMargin: "800px 0px" });
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, near] as const;
}

/**
 * Full-bleed live demo: one board, real serial hides and discovery collection.
 * Desktop keeps the art ratio; portrait phones get a tall panning window.
 */
export function DemoSection({ config }: { config: GameConfig }) {
  const { t, tf } = useI18n();
  const d = t.home.demo;
  const name = config.child.name;
  // Match the frame to the artwork so the world fills it exactly (no letterbox bars).
  const art = config.scenes[0]?.art;
  const [frame, near] = useNearViewport<HTMLDivElement>();
  return (
    <section id="demo" data-header-tone="sun" className="demo">
      <SkyClouds variant="sun" />
      <div className="fm-container demo__inner">
        <Reveal className="demo__head">
          <h2 className="demo__title">{tf(d.title, { name })}</h2>
          <p className="demo__lead">{tf(d.lead, { name })}</p>
        </Reveal>
        <div ref={frame} className="demo__frame" style={art ? { "--demo-art-ratio": `${art.width} / ${art.height}` } as React.CSSProperties : undefined}>
          {/* The play store is created once per mount; remount on a language switch so the demo speaks the new locale. */}
          {near ? <GameShell key={config.locale} config={config} demo /> : <DemoSkeleton />}
        </div>
        <div className="demo__foot">
          <p>{d.foot}</p>
          <Link href="/create" className="fm-btn fm-btn--night fm-btn--lg">
            {d.cta}
            <span className="fm-btn__arrow" aria-hidden />
          </Link>
        </div>
      </div>
    </section>
  );
}
