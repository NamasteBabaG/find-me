"use client";

import { useCallback, useEffect, useRef, type SyntheticEvent } from "react";
import { creationDraftHref } from "@/domain/creation-draft";
import { worldPurchaseDraftHref } from "@/domain/world-purchase";
import { PAYPLUS_FRAME_RETURN_PATH, isPayPlusFrameOutcome } from "@/lib/payplus-frame";
import { watchPayPlusSettlement } from "./watch-settlement";

export function payPlusReturnDestination(href: string, origin: string, gameId: string): string | null {
  const returned = new URL(href);
  if (returned.origin !== origin || returned.pathname !== PAYPLUS_FRAME_RETURN_PATH) return null;
  const outcome = returned.searchParams.get("outcome");
  if (!isPayPlusFrameOutcome(outcome)) return null;
  if (outcome === "success") return `/creating/${encodeURIComponent(gameId)}`;
  const checkout = outcome.startsWith("world-") ? worldPurchaseDraftHref(gameId, "checkout") : creationDraftHref("checkout", gameId);
  const state = outcome.endsWith("-declined") ? "declined" : "cancelled";
  return `${checkout}&${state}=1`;
}

export function PayPlusFrame({ checkoutUrl, gameId, orderId, title }: { checkoutUrl: string; gameId: string; orderId: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const leaving = useRef(false);
  const navigate = useCallback((href: string) => {
    if (leaving.current) return;
    leaving.current = true;
    window.location.replace(href);
  }, []);

  useEffect(() => {
    // Start navigation after React has attached the load handler.
    if (frame.current && frame.current.getAttribute("src") !== checkoutUrl) frame.current.src = checkoutUrl;
  }, [checkoutUrl]);

  useEffect(() => watchPayPlusSettlement(gameId, orderId, () => navigate(`/creating/${encodeURIComponent(gameId)}`)), [gameId, orderId, navigate]);

  function onLoad(event: SyntheticEvent<HTMLIFrameElement>) {
    let href: string | undefined;
    try {
      href = event.currentTarget.contentWindow?.location.href;
    } catch {
      return; // PayPlus and any bank page are cross-origin.
    }
    if (!href) return;
    const destination = payPlusReturnDestination(href, window.location.origin, gameId);
    if (destination) navigate(destination);
  }

  return <iframe
    ref={frame}
    id="pp_iframe"
    className="payplus-checkout__frame"
    title={title}
    allow={`payment ${new URL(checkoutUrl).origin}`}
    {...{ allowpaymentrequest: "" }}
    sandbox="allow-forms allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation"
    referrerPolicy="no-referrer"
    onLoad={onLoad}
  />;
}
