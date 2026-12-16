# פיילוט QA של משחק אחד, עד שישה ציורים במקביל

**עצור לפני תשלום.** הפיילוט מיועד למשחק אחד עם תקרת הרשאה של $4.00 לכל המשחק ו־$4.00 ליום. מותר לניסוי להיעצר לפני 27 הופעות. המימוש שומר $0.15 לעריכת Sunburst, ‏$0.50 ליצירת הייחוס ואת השריונים הקיימים לשיפוט. זהו שריון אמפירי מנתוני ייצור. מחיר הספק נקבע אחרי המענה והסכום שחויב עלול לחרוג מהשריון. חריגה עוצרת שליחות חדשות ומשאירה את החיוב האמיתי לבירור. הפקודות כאן מיועדות להרצה רק לאחר החלטת גיא וסקירה חוזרת.

## הכנה ובדיקה

1. גיא מאשר במפורש את השריון האמפירי ואת הסיכון של חיוב מעל לשריון, ומחליט אם להפעיל את הניסוי עם שישה ציורים. הסוקר מאמת את ה־SHA, את הרצת PostgreSQL המלאה עם תקרה יומית ואת עצירת המפעיל. גם אחרי אישור הפיילוט, נשמרת האפשרות לעצור מוקדם בתקרת $4.00.
2. קרן מקשרת עותק עבודה של הקומיט שעבר סקירה לפרויקט `find-me-qa`. היא בודקת את ה־SHA והעץ הנקי ואת שם הפרויקט לפני כל שינוי. הסביבה ששמה `production` בפקודות הבאות היא סביבת ברירת המחדל של פרויקט **QA**. את `<QA_SCOPE>` ואת `<REVIEWED_SHA>` מחליפים בערכים מאומתים.

   ```powershell
   git rev-parse HEAD
   git status --porcelain
   git log -1 --format=%H
   npx vercel link --project find-me-qa --scope <QA_SCOPE>
   npx vercel project inspect find-me-qa --scope <QA_SCOPE>
   ```

3. גיא מאשר את מזהה פרויקט Supabase הישן שבו נמצאות סכמות ה־QA. המזהה שנרשם בהקמת `qa` הוא `vvqjmaubdjndmjvcfxve`. קרן מאמתת ב־MCP באמצעות `list_projects` ו־`list_tables` עבור `qa` ועבור `qa_parallel_pilot`, לפני שינוי. [תיעוד המיגרציה של QA](passport/CODEX_CLAUDE_FIXES_20260917.md#qa-schema-receipt)

   קרן מכינה את ה־DDL מהקומיט הסקור עם ה־CLI שבגרסת Prisma של המאגר. הפקודות מייצרות קבצים מקומיים מעותק עם התקנת חבילות עצמאית. את ה־SQL עוטפים בטרנזקציה שמתחילה ב־`CREATE SCHEMA qa_parallel_pilot` וב־`SET LOCAL search_path TO qa_parallel_pilot`. קרן בודקת שכל ה־DDL מוגבל לסכמה הזו. גיא מאשר חשבון חיבור ייעודי ומוגבל היקף. המיגרציה נותנת לחשבון הזה `USAGE` על הסכמה והרשאות `SELECT, INSERT, UPDATE, DELETE` על הטבלאות בה. הסכמה נשארת מחוץ לסכמות החשופות ב־Data API. לאחר אישור גיא, קרן יכולה להריץ `apply_migration` דרך MCP עם מזהה הפרויקט המאומת, `name=qa_parallel_pilot` וה־SQL הסקור. היא מריצה שוב `list_tables` לסכמה החדשה.

   ```powershell
   New-Item -ItemType Directory -Force work | Out-Null
   $pilotSchema = Join-Path (Get-Location) 'work/qa-parallel-pilot.prisma'
   [IO.File]::WriteAllText($pilotSchema, (Get-Content prisma/schema.prisma -Raw -Encoding UTF8).Replace('"sqlite"', '"postgresql"'))
   npx prisma migrate diff --from-empty --to-schema-datamodel $pilotSchema --script --output work/qa-parallel-pilot.ddl.sql
   ```

4. גיא יוצר מפתח OpenAI ייעודי לפרויקט ספק נפרד של הפיילוט, עם הרשאות לעריכת תמונות ולסקירות שהעובד משתמש בהן. הוא שומר את המפתח ב־`OPENAI_API_KEY` בממשק הסודות של `find-me-qa` ומוודא שקיימת שם גם הגדרת `ANTHROPIC_API_KEY` שה־factory של הסקירות דורש כדי להיבנות. גיא או קרן, לפי ההרשאה בפרויקט, מגדירים את `DATABASE_URL` ל־transaction pooler של פרויקט ה־QA הישן עם `schema=qa_parallel_pilot&pgbouncer=true&connection_limit=1&pool_timeout=10`. גיא נותן לקרן גישה לכספת עם פרטי החיבור הייעודיים כדי שתוכל לעצור את הפיילוט בעצמה. גיא מגדיר ב־`QA_TESTER_EMAILS` מורשה בדיקה אחד. קרן מוודאת שהסכמה והטיוטה המיועדת ריקות מעבודות אחרות.

## פריסה והרשמה

1. קרן מגדירה בפרויקט QA את הערכים הבאים. לכל ערך קיים היא מריצה `npx vercel env update <KEY> production --value <VALUE> --yes --scope <QA_SCOPE>`. לשדות החדשים בטבלה היא משתמשת ב־`npx vercel env add <KEY> production --value <VALUE> --type config --yes --scope <QA_SCOPE>`.

   | משתנה | ערך |
   | --- | --- |
   | `APP_ENV` | `qa` |
   | `ENGINE_RELEASE` | `off` |
   | `PAYMENT_PROVIDER` | `mock` |
   | `QA_WIZARD_MOCK` | `off` |
   | `STORAGE_PROVIDER` | `db` |
   | `EMAIL_PROVIDER` | `console` |
   | `GENERATION_ENABLED` | `off` עד לשלב ההפעלה |
   | `GENERATION_PROVIDER` | `openai` עם מפתח הפיילוט הייעודי של QA |
   | `GENERATION_MODEL` | `gpt-image-2` לייחוס |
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
   | `LOCAL_PATCH_PARALLEL_EMPIRICAL_BOUND` | `off` עד אישור גיא, `accepted` רק עבור ההפעלה שאושרה |
   | `LOCAL_PATCH_PARALLEL_PAINTS` | `6` |
   | `LOCAL_PATCH_PARALLEL_PILOT_GAME_ID` | המזהה המדויק של הטיוטה היחידה |

   תקרת המשחק מקודדת כ־4,000,000 מיקרו־דולר. אין הקצאות השלמה, הארכת תקציב או העלאה ידנית של היתרה. גיא מגדיר מראש הרשאת QA אחת במסגרת הרשאות הבדיקה הקיימות ושומר את הפרטים בממשק הסודות.

2. קרן פורסת מהקומיט המקומי דרך CLI. היא בודקת את הפריסה המבודדת ואת הגנת הגישה לפני קידום לדומיין QA.

   ```powershell
   npx vercel deploy --prod --skip-domain --archive=tgz --scope <QA_SCOPE>
   npx vercel inspect <QA_DEPLOYMENT> --scope <QA_SCOPE>
   npx vercel promote <QA_DEPLOYMENT> --scope <QA_SCOPE>
   ```

3. קרן פותחת באשף QA טיוטת Detective ועוצרת לפני העלאת תמונה. היא רושמת את מזהה המשחק ומגדירה אותו ב־`LOCAL_PATCH_PARALLEL_PILOT_GAME_ID`. את הפקודות מריצים מחלון PowerShell ייעודי בעותק המקושר ל־QA עם התקנת חבילות עצמאית. קרן טוענת פעם אחת את חיבור ה־QA מהכספת באמצעות קלט מוסתר. Vercel מאפשר להשתמש ב־Secrets בפריסה, ולכן הפקודה המקומית מקבלת את החיבור מהכספת בזיכרון. את החלון משאירים זמין לעצירה. `enroll` מסרב לטיוטה שכבר יש לה תמונה, הזמנה, עבודה או רישומי חיוב. [תיעוד Config ו־Secret של Vercel](https://vercel.com/changelog/environment-variables-now-use-config-and-secret-types)

   ```powershell
   $env:APP_ENV = 'qa'
   $env:PAYMENT_PROVIDER = 'mock'
   $env:GENERATION_PROVIDER = 'mock'
   $env:GENERATION_ENABLED = 'off'
   $env:GENERATION_DAILY_CENTS = '400'
   $env:LOCAL_PATCH_PARALLEL_PILOT_GAME_ID = '<GAME_ID>'
   $pilotConnection = Read-Host 'QA pilot database connection' -AsSecureString
   function Invoke-ParallelPilotQa {
     param([ValidateSet('prepare', 'enroll', 'status', 'stop')][string]$Command)
     $env:DATABASE_URL = [System.Net.NetworkCredential]::new('', $pilotConnection).Password
     try {
       if ($Command -eq 'prepare') { node scripts/prisma-generate.mjs }
       else { npx tsx scripts/parallel-hides-qa.ts $Command $env:LOCAL_PATCH_PARALLEL_PILOT_GAME_ID }
       if ($LASTEXITCODE -ne 0) { throw 'QA pilot command failed' }
     } finally { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
   }
   Invoke-ParallelPilotQa prepare
   Invoke-ParallelPilotQa enroll
   Invoke-ParallelPilotQa status
   ```

4. לאחר אישור הסוקר והחלטת גיא, קרן מריצה באותו פרויקט את שלוש פקודות ההפעלה ופורסת שוב את אותו SHA לפי שלב 2. היא מוודאת שהמשחק היחיד רשום, מעלה תמונת פנים סינתטית מקומית המתאימה לפילטר, בוחרת חבילת עולם אחד ומשלימה תשלום מדומה באשף QA. העובד יוצר ובודק את הייחוס בעצמו מהתמונה הסינתטית.

   ```powershell
   npx vercel env update LOCAL_PATCH_PARALLEL_EMPIRICAL_BOUND production --value accepted --yes --scope <QA_SCOPE>
   npx vercel env update LOCAL_PATCH_PARALLEL_HIDES production --value on --yes --scope <QA_SCOPE>
   npx vercel env update GENERATION_ENABLED production --value on --yes --scope <QA_SCOPE>
   ```

## מעקב ועצירה

קרן עוקבת לפי מזהה המשחק בלבד בעמוד מנהל QA ומריצה את `status` בין גלים. הפקודה מציגה את התקרה, החיוב, השארית ושריונים במצב `pending` או `unknown`. `holdReason` מציג עצירה בתקרה, עצירת מפעיל או חריגת ספק. `overrun` מציג מפתח בקשה, שריון והחיוב שהתקבל. הצלחה היא `READY` עם 27 הופעות. עצירה נקייה לפני `READY` בתקרה היא תוצאה מותרת. קרן יכולה למחוק את משחק הבדיקה מן הממשק לאחר התחשבנות. במקרה של חיוב לא ידוע או חריגה, גיא בודק את קבלת הספק לפני כל החלטה על חידוש ההרצה.

```powershell
Invoke-ParallelPilotQa status
```

קרן מפעילה את פקודת העצירה מיד כשיש חיוב בלתי מוסבר, מיצוי תקציב או בקשת עצירה. הרשומה נכתבת תחת נעילת ההקצאה ונבדקת גם לפני שליחה. בקשות שכבר יצאו יכולות להתחשבן. שריון שמצבו עדיין לא נודע נשאר פתוח לבירור. לאחר שהפקודה מציגה `stopped: true`, קרן מכבה את שני הדגלים ואת `GENERATION_ENABLED` ופורסת את הגרסה הכבויה ל־QA לפי שלב 2.

```powershell
Invoke-ParallelPilotQa stop
Invoke-ParallelPilotQa status
npx vercel env update LOCAL_PATCH_PARALLEL_HIDES production --value off --yes --scope <QA_SCOPE>
npx vercel env update LOCAL_PATCH_PARALLEL_EMPIRICAL_BOUND production --value off --yes --scope <QA_SCOPE>
npx vercel env update GENERATION_ENABLED production --value off --yes --scope <QA_SCOPE>
```

הפקודות מבוססות על [Vercel deployment CLI](https://vercel.com/docs/cli/deploy), [Vercel environment CLI](https://vercel.com/docs/cli/env) ו־[Supabase MCP](https://supabase.com/docs/guides/ai-tools/mcp).
