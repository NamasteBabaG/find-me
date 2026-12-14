"use client";

import { useEffect, useState } from "react";
import { GA4_FRAME_ORIGIN, GA4_FRAME_PATH, GA4_VISIT_KEY, type PublicAnalyticsPage } from "@/infra/analytics/ga4";

function anonymousVisitId(): string {
  const generated = crypto.randomUUID();
  try {
    const visitId = sessionStorage.getItem(GA4_VISIT_KEY);
    if (visitId) return visitId;
    sessionStorage.setItem(GA4_VISIT_KEY, generated);
  } catch {
    // A browser with storage disabled can still send this one anonymous view.
  }
  return generated;
}

export function AnalyticsFrame({ page }: { page: PublicAnalyticsPage }) {
  const [mounted, setMounted] = useState(false);
  // Start loading only when React can receive the frame load event.
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return <iframe
    src={`${GA4_FRAME_ORIGIN}${GA4_FRAME_PATH}/${page}`}
    onLoad={event => event.currentTarget.contentWindow?.postMessage({ visitId: anonymousVisitId() }, GA4_FRAME_ORIGIN)}
    sandbox="allow-scripts allow-same-origin"
    referrerPolicy="no-referrer"
    hidden
    aria-hidden
  />;
}
