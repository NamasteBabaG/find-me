// The few words the map needs before the extra games are open. The rest loads with the games, in afterplay.ts.
const he = {
  busy: "פותחים את התמונות…",
  fail: "לא הצלחנו לפתוח את כל האיורים. אפשר לנסות שוב.",
  lastBoard: "נשאר עוד ציור אחד",
  leftBoards: "נשארו עוד {count} ציורים",
  waiting: "3 משחקים מחכים בסוף המסע",
};
const en: typeof he = {
  busy: "Opening the pictures…",
  fail: "We couldn’t open all the pictures. You can try again.",
  lastBoard: "One picture to go",
  leftBoards: "{count} pictures to go",
  waiting: "3 games await at the end of your journey",
};

export const afterGate = { he, en };
