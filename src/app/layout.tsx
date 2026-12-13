import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { I18nProvider } from "@/i18n/client";
import { getI18n } from "@/i18n/server";
import { env } from "@/lib/env";
import { dirOf } from "@/i18n/config";
import { InteractionFeedback } from "@/ui/InteractionFeedback";
import "./globals.css";

// Rubik carries the site (400–900, Latin + Hebrew). Fredoka is reserved for kid-facing game UI.
const rubik = localFont({ src: "./fonts/rubik-variable.ttf", weight: "400 900", variable: "--font-rubik", display: "swap" });
const fredoka = localFont({ src: "./fonts/fredoka-variable.ttf", weight: "400 600", variable: "--font-fredoka", display: "swap" });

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
