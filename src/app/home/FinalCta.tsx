"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/client";
import { Joy } from "./HomeArt";
import { SkyClouds } from "@/ui/SkyClouds";

/** The close: the sun sheet, the two ways on, and the brand's eyes peeking over its bottom edge. */
export function FinalCta() {
  const { t } = useI18n();
  const f = t.home.final;
  return (
    <section id="final" data-header-tone="white" className="final band band--white">
      <div className="fm-container">
        <div className="fm-sheet final__sheet">
          <SkyClouds variant="sun" />
          <h2 className="final__title">{f.title}</h2>
          <p className="final__lead">{f.lead}</p>
          <div className="final__cta fm-row fm-row--center">
            <Link href="/create" className="fm-btn fm-btn--night fm-btn--lg">
              {f.cta}
              <span className="fm-btn__arrow" aria-hidden />
            </Link>
            <a href="#pricing" className="fm-btn fm-btn--white fm-btn--lg">
              {f.pricing}
            </a>
          </div>
          <Joy which="goodbye" />
          <Joy which="sky" />
        </div>
      </div>
    </section>
  );
}
