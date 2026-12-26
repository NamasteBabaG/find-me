"use client";

import type { Picture } from "@/domain/game/afterplay";
import type { Locale } from "@/i18n/config";
import { PrintDesk } from "@/game/afterplay/ActivityDialog";
import "@/game/afterplay/afterplay.css";

export function SavedBoardCheck({ board, locale }: { board: Picture; locale: Locale }) {
  return (
    <main className="ap-dialog">
      <PrintDesk
        order={{ kind: "boards", turn: 0, shelves: [{ id: board.id, title: board.title, boards: [board] }] }}
        lang={locale}
        allowPrint
        back={() => window.location.assign("/qa/afterplay?view=map&games=1")}
      />
    </main>
  );
}
