import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { I18nProvider } from "@/i18n/client";
import { getI18n } from "@/i18n/server";
import { env } from "@/lib/env";
import { dirOf } from "@/i18n/config";
import { InteractionFeedback } from "@/ui/InteractionFeedback";
import "./globals.css";

// Rubik carries the site (400–900, Latin + Hebrew) and every heading, so it is preloaded. Fredoka is reserved for
// kid-facing game UI: nothing of it is on screen when a page first paints, so it loads when used instead of
// competing with the first picture. Both are the pinned upstream TTFs re-wrapped losslessly as WOFF2 (sources.json).
// Its stand-in while it loads is "Rubik Metric Fallback" (src/styles/base.css): next/font's single Arial estimate laid
// the Hebrew hero out narrower than Rubik, and the page moved when the font arrived.
const rubik = localFont({ src: "./fonts/rubik-variable.woff2", weight: "400 900", variable: "--font-rubik", display: "swap", preload: true, adjustFontFallback: false, fallback: ["Rubik Metric Fallback"] });
const fredoka = localFont({ src: "./fonts/fredoka-variable.woff2", weight: "400 600", variable: "--font-fredoka", display: "swap", preload: false });

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return {
    // Relative URLs in metadata (canonical, alternates, share picture) resolve against the site's own address.
    metadataBase: new URL(env().APP_URL),
    title: { default: t.meta.title, template: `%s · ${t.common.brand}` },
    description: t.meta.description,
    robots: { index: env().APP_ENV !== "qa", follow: env().APP_ENV !== "qa" },
  };
}

// No maximumScale / userScalable: browser zoom stays available (a11y). The game
// handles its own pinch gestures inside the viewport (touch-action: none).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#FBF8F2",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { locale, t } = await getI18n();
  return (
    <html lang={locale} dir={dirOf(locale)} className={`${rubik.variable} ${fredoka.variable}`}>
      <body>
        <InteractionFeedback />
        <I18nProvider locale={locale} dict={t}>
          {children}
        </I18nProvider>
      </body>
    </html>
  );
}
