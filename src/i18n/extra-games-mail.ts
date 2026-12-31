const en = {
  subject: "Three more games with {name} are open",
  title: "Every hiding spot found. Now there’s more!",
  body: "The nine pictures with {name} have turned into three new games. They’re part of your game and already open.",
  games: {
    boards: { name: "Search pictures", text: "Find {name} three times in every picture" },
    puzzle: { name: "Puzzle", text: "Put each picture back together, piece by piece" },
    memory: { name: "Memory game", text: "40 cards, 20 pairs, alone or in twos" },
  },
  print: "You can print all three at home too. It’s easiest from a computer.",
  button: "Open the games",
  signIn: "The games open after you sign in to your family area with this email address.",
};

const he: typeof en = {
  subject: "נפתחו עוד שלושה משחקים עם {name}",
  title: "כל המחבואים נמצאו. עכשיו יש עוד!",
  body: "תשעת הציורים עם {name} הפכו לשלושה משחקים חדשים. הם חלק מהמשחק שלכם וכבר פתוחים.",
  games: {
    boards: { name: "ציורי חיפוש", text: "מוצאים את {name} שלוש פעמים בכל ציור" },
    puzzle: { name: "פאזל", text: "מרכיבים כל ציור, חלק אחרי חלק" },
    memory: { name: "משחק זיכרון", text: "40 קלפים, 20 זוגות, לבד או בשניים" },
  },
  print: "את שלושתם אפשר גם להדפיס בבית. הכי נוח מהמחשב.",
  button: "לפתיחת המשחקים",
  signIn: "המשחקים נפתחים אחרי כניסה לאזור המשפחתי עם כתובת המייל הזו.",
};

export const extraGamesMailCopy = { he, en };
