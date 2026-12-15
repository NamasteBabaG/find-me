# פיילוט QA של משחק אחד, עד שישה ציורים במקביל

**סטטוס הסבב: עצור לפני תשלום.** ממשק העריכה הציבורי של Sunburst מחזיר שימוש אחרי השליחה. הוא לא נותן תקרה חוזית שאפשר לאמת מראש לכל הקלטים, המסכה והפלט. גם יצירת תמונת הייחוס דורשת תקרה כזאת. המימוש הנוכחי תומך במתאם בדיקה עם חוזה מוזרק וחוסם את מסלול התשלום. הסכום שכבר אושר לפיילוט הוא $4.00 למשחק אחד, בכפוף לסגירת החסם ולסקירה חוזרת. הפקודות כאן נכתבו לעיון בלבד.

## הכנה ובדיקה

1. גיא מקבל תקרה אכיפה ליצירת הייחוס ולעריכה, מאמת את תמחור שתי הבדיקות ומאשר חישוב שמכסה את כל המשחק בתוך $4.00. הסוקר מאמת את הקומיט שמחבר את המתאמים ואת ה־SHA המקומי. מפעילים עם שישה ציורים רק לאחר שתי הבדיקות.
2. קרן מקשרת עותק עבודה של הקומיט שעבר סקירה לפרויקט `find-me-qa`. היא בודקת את ה־SHA והעץ הנקי ואת שם הפרויקט לפני כל שינוי. הסביבה ששמה `production` בפקודות הבאות היא סביבת ברירת המחדל של פרויקט **QA**. את `<QA_SCOPE>` ואת `<REVIEWED_SHA>` מחליפים בערכים מאומתים.

   ```powershell
   git rev-parse HEAD
   git status --porcelain
   git log -1 --format=%H
   npx vercel link --project find-me-qa --scope <QA_SCOPE>
   npx vercel project inspect find-me-qa --scope <QA_SCOPE>
   ```

3. גיא מכין ב־QA מסד מבודד עם הסכמה `qa_parallel_pilot`, הרשאות של QA בלבד וחשבון ספק מבודד. הוא מפנה את `DATABASE_URL` ל־transaction pooler של QA עם `schema=qa_parallel_pilot&pgbouncer=true&connection_limit=1&pool_timeout=10`. הוא מזין ערכים רגישים בממשק הסודות של QA. קרן בודקת שהסכמה מוכנה ושאין בה עבודת גנרציה נוספת. פרטי החיבור, התמונות וקישורי הגישה נשארים בערוצים הפרטיים.

## פריסה והרשמה

1. קרן מגדירה בפרויקט QA את הערכים הבאים. לכל ערך קיים היא מריצה `npx vercel env update <KEY> production --value <VALUE> --yes --scope <QA_SCOPE>`. לערך חדש היא משתמשת ב־`npx vercel env add <KEY> production --value <VALUE> --yes --scope <QA_SCOPE>`.

   | משתנה | ערך |
   | --- | --- |
   | `APP_ENV` | `qa` |
   | `ENGINE_RELEASE` | `off` |
   | `PAYMENT_PROVIDER` | `mock` |
   | `QA_WIZARD_MOCK` | `off` |
   | `STORAGE_PROVIDER` | `db` |
   | `GENERATION_ENABLED` | `off` עד לשלב ההפעלה |
   | `GENERATION_PROVIDER` | `openai`, רק לאחר שמחוברים המתאמים המוסמכים |
   | `GENERATION_MODEL` | `gpt-image-2` לייחוס, תחת חוזה מחייב |
   | `GENERATION_QUALITY` | `medium` לייחוס |
   | `GENERATION_DAILY_CENTS` | `400` |
   | `SEARCH_LEVEL_CHOICE` | `on` |
   | `LOCAL_PATCH_PAINTER` | `sunburst-v1` |
   | `LOCAL_PATCH_PROMPT_RELEASE` | `v19` |
   | `LOCAL_PATCH_IDENTITY_SOURCE` | `full-source-v1` |
   | `LOCAL_PATCH_VISUAL_REVIEW` | `dual-high-v3` |
   | `LOCAL_PATCH_LEAN` | `lean-v1` |
   | `LOCAL_PATCH_QUALITY_CHANNEL` | `sync` |
   | `LOCAL_PATCH_PARALLEL_HIDES` | `off` להכנת הטיוטה, `on` להפעלה |
   | `LOCAL_PATCH_PARALLEL_PAINTS` | `6` |
   | `LOCAL_PATCH_PARALLEL_PILOT_GAME_ID` | המזהה המדויק של הטיוטה היחידה |

   תקרת המשחק מקודדת כ־4,000,000 מיקרו־דולר. אין הקצאות השלמה, הארכת תקציב או העלאה ידנית של היתרה. גיא מגדיר מראש הרשאת QA אחת במסגרת הרשאות הבדיקה הקיימות ושומר את הפרטים בממשק הסודות.

2. קרן פורסת מהקומיט המקומי דרך CLI. היא בודקת את הפריסה המבודדת ואת הגנת הגישה לפני קידום לדומיין QA.

   ```powershell
   npx vercel deploy --prod --skip-domain --archive=tgz --scope <QA_SCOPE>
   npx vercel inspect <QA_DEPLOYMENT> --scope <QA_SCOPE>
   npx vercel promote <QA_DEPLOYMENT> --scope <QA_SCOPE>
   ```

3. קרן פותחת באשף QA טיוטת Detective ועוצרת לפני העלאת תמונה. היא רושמת את מזהה המשחק ומגדירה אותו ב־`LOCAL_PATCH_PARALLEL_PILOT_GAME_ID`. מהעותק המקושר ל־QA, עם לקוח Prisma ל־PostgreSQL שהותקן באופן עצמאי, היא מריצה את ההרשמה ואת בדיקת המצב. `enroll` מסרב לטיוטה שכבר יש לה תמונה, הזמנה, עבודה או רישומי חיוב.

   ```powershell
   npx vercel env run -e production -- npx tsx scripts/parallel-hides-qa.ts enroll <GAME_ID>
   npx vercel env run -e production -- npx tsx scripts/parallel-hides-qa.ts status <GAME_ID>
   ```

4. לאחר אישור הסוקר ותקרת עלות מאומתת, קרן מעדכנת `LOCAL_PATCH_PARALLEL_HIDES=on` ו־`GENERATION_ENABLED=on` באותו פרויקט, ופורסת שוב את אותו SHA דרך CLI לפי שלב 2. היא מוודאת שהמשחק היחיד רשום, מעלה תמונת פנים סינתטית שמורה מקומית המתאימה לפילטר הבדיקה, בוחרת חבילת עולם אחד ומשלימה תשלום מדומה באשף QA. ההזמנה המדומה עוברת במסלול הרגיל של התור. אין להשתמש בתמונת ילד אמיתי.

## מעקב ועצירה

קרן עוקבת לפי מזהה המשחק בלבד בעמוד מנהל QA וליד כל גל מפעילה את פקודת `status`. היא בודקת שההתחייבות הכוללת נשארת בתוך התקרה, שהקבלות נסגרות וש־27 מתוך 27 הופעות הושלמו לפני `READY`.

```powershell
npx vercel env run -e production -- npx tsx scripts/parallel-hides-qa.ts status <GAME_ID>
```

קרן מפעילה את פקודת העצירה מיד כשיש חיוב בלתי מוסבר, מיצוי תקציב או בקשת עצירה. הרשומה נכתבת תחת נעילת ההקצאה ונבדקת גם לפני שליחה. עריכות שכבר קיבלו הרשאת שליחה יכולות לחזור ולהיסגר בחשבונאות. רזרבה שמצבה עדיין לא נודע נשארת פתוחה לבירור. לאחר שהפקודה מציגה `stopped: true`, קרן מכבה גם את הדגל ואת `GENERATION_ENABLED` ומפרסמת את הגרסה הכבויה ל־QA לפי שלב 2.

```powershell
npx vercel env run -e production -- npx tsx scripts/parallel-hides-qa.ts stop <GAME_ID>
npx vercel env run -e production -- npx tsx scripts/parallel-hides-qa.ts status <GAME_ID>
npx vercel env update LOCAL_PATCH_PARALLEL_HIDES production --value off --yes --scope <QA_SCOPE>
npx vercel env update GENERATION_ENABLED production --value off --yes --scope <QA_SCOPE>
```

מקורות לפקודות [Vercel deployment CLI](https://vercel.com/docs/cli/deploy) ו־[Vercel environment CLI](https://vercel.com/docs/cli/env).
