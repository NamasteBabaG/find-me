"use client";

import { useEffect } from "react";

/** One listener for the visible illustrations. Leave the fixed gaze in place for touch and reduced motion. */
export function HomeMotion() {
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || typeof matchMedia === "undefined") return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const visible = new Set<HTMLElement>();
    const observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        const mark = target as HTMLElement;
        if (isIntersecting) {
          visible.add(mark);
          mark.closest(".joy")?.classList.add("j-wake");
        } else visible.delete(mark);
      }
    });
    document.querySelectorAll(".joy .tile, .fm-header--clear .fm-logo__mark").forEach(el => observer.observe(el));
    let frame = 0;
    function follow(e: PointerEvent) {
      if (e.pointerType !== "mouse" || frame || reduced.matches) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        for (const mark of visible) {
          const rect = mark.getBoundingClientRect();
          const x = e.clientX - rect.left - rect.width / 2;
          const y = e.clientY - rect.top - rect.height / 2;
          const distance = Math.max(40, Math.hypot(x, y));
          mark.style.setProperty("--eye-x", distance > 400 ? "" : `${-1.9 + 2.2 * x / distance}px`);
          mark.style.setProperty("--eye-y", distance > 400 ? "" : `${-1.4 + 2.6 * y / distance}px`);
        }
      });
    }
    window.addEventListener("pointermove", follow);
    return () => {
      observer.disconnect();
      window.removeEventListener("pointermove", follow);
      cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}
