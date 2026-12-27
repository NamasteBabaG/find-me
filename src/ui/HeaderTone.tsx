"use client";

import { useEffect, useRef } from "react";

/** Below this the page counts as still at its top, so a nudge or a bounce does not dress the header. */
const TOP_PX = 8;

/**
 * The home header wears the colour of what is behind it. Each section names its tone (`data-header-tone`); the one
 * crossing the header's middle line is written on the header, and ui.css turns it into a ground and an ink.
 * The browser reports the crossings, so nothing is measured or painted per frame of a scroll.
 */
export function HeaderTone() {
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const header = anchor.current?.closest<HTMLElement>("header");
    if (!header) return;
    const onScroll = () => header.toggleAttribute("data-scrolled", window.scrollY > TOP_PX);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    if (typeof IntersectionObserver === "undefined") return () => window.removeEventListener("scroll", onScroll);

    const sections = Array.from(document.querySelectorAll<HTMLElement>("[data-header-tone]"));
    let observer: IntersectionObserver | undefined;
    const observe = () => {
      observer?.disconnect();
      const line = Math.round(header.offsetHeight / 2);
      const behind = new Set<Element>();
      observer = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting) behind.add(target);
          else behind.delete(target);
        }
        // Two neighbours can share the line for a pixel; the later one is the one arriving.
        const tone = sections.filter(section => behind.has(section)).at(-1)?.dataset.headerTone;
        if (tone) header.dataset.tone = tone;
      }, { rootMargin: `${-line}px 0px ${line + 1 - window.innerHeight}px 0px` });
      for (const section of sections) observer.observe(section);
    };
    observe();
    window.addEventListener("resize", observe);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", observe);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  return <span ref={anchor} hidden />;
}
