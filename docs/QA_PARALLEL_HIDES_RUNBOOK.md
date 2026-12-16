# פיילוט QA של משחק אחד, ברוחב קבוע של שלושה ציורים

**עצור לפני תשלום.** הפיילוט מיועד למשחק אחד עם תקרת הרשאה של $4.00 לכל המשחק ו־$4.00 ליום. מותר לניסוי להיעצר לפני 27 הופעות. המימוש שומר $0.15 לעריכת Sunburst, ‏$0.50 ליצירת הייחוס ואת השריונים הקיימים לשיפוט. זהו שריון אמפירי מנתוני ייצור. מחיר הספק נקבע אחרי המענה והסכום שחויב עלול לחרוג מהשריון. חריגה עוצרת שליחות חדשות ומשאירה את החיוב האמיתי לבירור. הפקודות כאן מיועדות להרצה רק לאחר החלטת גיא וסקירה חוזרת.

## הכנה ובדיקה

1. גיא אישר את השריון האמפירי ואת תקרת ההרשאה של $4.00. הסוקר מאמת את ה־SHA, את הרצת PostgreSQL ברוחב 3 עם תקרה יומית ואת עצירת שני נתיבי הזהות. מתחילים ומסיימים את אותו משחק עם `LOCAL_PATCH_PARALLEL_PAINTS=3`. השינוי הבא ברוחב יהיה בניסוי נפרד.
2. גיא מוסר לקרן את מזהה `prj_…` ואת ה־scope מתוך Settings של פרויקט Vercel ששמו `find-me-qa`. קרן מקשרת עותק נקי של ה־SHA הסקור ובודקת שהקישור תואם למזהה ולשם. הסביבה ששמה `production` בפקודות היא הסביבה הפעילה של פרויקט **QA**. לפני כל מיגרציה, שינוי סוד, `enroll`, `stop` או `resume`, מבצע הפעולה מריץ את בדיקת Vercel ומוודא גם שפרויקט Supabase הוא `vvqjmaubdjndmjvcfxve`. כל חוסר התאמה עוצר את הפעולה. `pazdlpginuhnobeedzyn` הוא פרויקט הייצור ומחוץ להיקף.

   ```powershell
   git rev-parse HEAD
   git status --porcelain
   $qaVercelProjectId = '<QA_VERCEL_PROJECT_ID>'
   $qaScope = '<QA_SCOPE>'
   npx vercel link --project find-me-qa --scope $qaScope
   function Assert-ParallelPilotVercel {
     $qaLink = Get-Content -LiteralPath '.vercel/project.json' -Raw | ConvertFrom-Json
     if ($qaVercelProjectId -notmatch '^prj_' -or $qaLink.projectName -cne 'find-me-qa' -or $qaLink.projectId -cne $qaVercelProjectId) {
       throw 'Verify the linked find-me-qa project ID'
     }
     npx vercel project inspect --non-interactive --scope $qaScope | Out-Host
     if ($LASTEXITCODE -ne 0) { throw 'QA project inspection failed' }
   }
   Assert-ParallelPilotVercel
   ```

3. גיא מאשר את ה־DDL ואת החשבון המוגבל. קרן מאמתת ב־MCP באמצעות `list_projects` ובאמצעות `list_tables` עם `project_id=vvqjmaubdjndmjvcfxve` עבור `qa` ועבור `qa_parallel_pilot`. היא מריצה שוב את בדיקת שני היעדים לפני המיגרציה. [תיעוד המיגרציה של QA](passport/CODEX_CLAUDE_FIXES_20260917.md#qa-schema-receipt)

   קרן מכינה את ה־DDL מהקומיט הסקור עם ה־CLI שבגרסת Prisma של המאגר. הפקודות מייצרות קבצים מקומיים מעותק עם התקנת חבילות עצמאית. את ה־SQL עוטפים בטרנזקציה שמתחילה ב־`CREATE SCHEMA qa_parallel_pilot` וב־`SET LOCAL search_path TO qa_parallel_pilot`. קרן בודקת שכל ה־DDL מוגבל לסכמה הזו. המיגרציה נותנת לחשבון המוגבל `USAGE` על הסכמה והרשאות `SELECT, INSERT, UPDATE, DELETE` על הטבלאות בה. הסכמה נשארת מחוץ לסכמות החשופות ב־Data API. לאחר אישור גיא ובדיקת היעדים, קרן מריצה `apply_migration` עם `project_id=vvqjmaubdjndmjvcfxve`, ‏`name=qa_parallel_pilot` וה־SQL הסקור. היא מריצה שוב `list_tables` לסכמה החדשה.

   ```powershell
   New-Item -ItemType Directory -Force work | Out-Null
   $pilotSchema = Join-Path (Get-Location) 'work/qa-parallel-pilot.prisma'
   [IO.File]::WriteAllText($pilotSchema, (Get-Content prisma/schema.prisma -Raw -Encoding UTF8).Replace('"sqlite"', '"postgresql"'))
   npx prisma migrate diff --from-empty --to-schema-datamodel $pilotSchema --script --output work/qa-parallel-pilot.ddl.sql
   ```

4. אחרי אישור הסוקר ל־B, גיא מאמת את שני היעדים לפני כל שינוי סוד. הוא שומר את המפתח הייעודי שכבר נוצר ב־`OPENAI_API_KEY` של `find-me-qa`, מאמת את הגדרת `ANTHROPIC_API_KEY` ומגדיר ב־`QA_TESTER_EMAILS` מורשה בדיקה אחד. גיא או קרן, לפי ההרשאה בפרויקט, מגדירים את `DATABASE_URL` ל־Shared Pooler במצב transaction של פרויקט QA עם `schema=qa_parallel_pilot&pgbouncer=true&connection_limit=1&pool_timeout=10`. לפני השמירה משווים ל־Connect של הפרויקט המאומת את המארח, פורט 6543 והמשתמש `<QA_PILOT_ROLE>.vvqjmaubdjndmjvcfxve`. גיא נותן לקרן גישה לכספת, מוסר לה את שם החשבון המוגבל ואת מארח ה־pooler, ומאשר שהסכמה ריקה מעבודות אחרות. תקציב הספק המוגדר הוא $10. העובד אוכף בנפרד את תקרות ההרשאה של $4.00. [חיבור ל־PostgreSQL ב־Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres)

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
   | `LOCAL_PATCH_PARALLEL_PAINTS` | `3` לכל אורך המשחק |
   | `LOCAL_PATCH_PARALLEL_PILOT_GAME_ID` | לא מוגדר בפריסה הראשונה. נקבע אחרי יצירת הטיוטה היחידה |

   תקרת המשחק מקודדת כ־4,000,000 מיקרו־דולר. אין הקצאות השלמה, הארכת תקציב או העלאה ידנית של היתרה. גיא מגדיר מראש הרשאת QA אחת במסגרת הרשאות הבדיקה הקיימות ושומר את הפרטים בממשק הסודות.

2. קרן מריצה `npx vercel env ls production --scope $qaScope` ומוודאת ש־`LOCAL_PATCH_PARALLEL_PILOT_GAME_ID` חסר. היא מסירה הגדרה ישנה בממשק QA אם נמצאה. בפריסה הראשונה הדגלים והיצירה כבויים. קרן פורסת מהקומיט המקומי דרך CLI, בודקת את הגנת הגישה לפני קידום לדומיין QA ומוודאת שהתור שקט.

   ```powershell
   npx vercel deploy --prod --skip-domain --archive=tgz --regions fra1 --scope $qaScope
   $qaDeployment = '<QA_DEPLOYMENT>'
   npx vercel inspect $qaDeployment --scope $qaScope
   npx vercel promote $qaDeployment --scope $qaScope
   ```

3. קרן פותחת באשף QA טיוטת Detective ועוצרת לפני העלאת תמונה. היא רושמת את מזהה המשחק ומוסיפה אותו ל־Vercel בעזרת `npx vercel env add LOCAL_PATCH_PARALLEL_PILOT_GAME_ID production --value <GAME_ID> --type config --yes --scope $qaScope`. את הפקודות המקומיות מריצים מחלון PowerShell ייעודי בעותק המקושר ל־QA עם התקנת חבילות עצמאית. קרן טוענת את חיבור ה־QA מהכספת באמצעות קלט מוסתר ומשאירה את החלון זמין לעצירה. הפקודה בודקת את קישור Vercel ואת חשבון החיבור בפרויקט Supabase, בלי להדפיס את פרטי החיבור. `enroll` מסרב לטיוטה שכבר יש לה תמונה, הזמנה, עבודה או רישומי חיוב. [תיעוד Config ו־Secret של Vercel](https://vercel.com/changelog/environment-variables-now-use-config-and-secret-types)

   ```powershell
   $env:APP_ENV = 'qa'
   $env:PAYMENT_PROVIDER = 'mock'
   $env:GENERATION_PROVIDER = 'mock'
   $env:GENERATION_ENABLED = 'off'
   $env:GENERATION_DAILY_CENTS = '400'
   $env:LOCAL_PATCH_PARALLEL_PILOT_GAME_ID = '<GAME_ID>'
   $qaPoolerHost = '<QA_TRANSACTION_POOLER_HOST>'
   $qaPilotRole = '<QA_PILOT_ROLE>'
   $qaSupabaseRef = 'vvqjmaubdjndmjvcfxve'
   $pilotConnection = Read-Host 'QA pilot database connection' -AsSecureString
   function Invoke-ParallelPilotQa {
     param([ValidateSet('prepare', 'enroll', 'status', 'stop', 'resume')][string]$Command)
     Assert-ParallelPilotVercel
     $qaSecret = [System.Net.NetworkCredential]::new('', $pilotConnection).Password
     $qaUri = $null
     if (-not [Uri]::TryCreate($qaSecret, [UriKind]::Absolute, [ref]$qaUri)) { throw 'Invalid QA database connection' }
     $qaUser = [Uri]::UnescapeDataString(($qaUri.UserInfo -split ':', 2)[0])
     if ($qaUri.Scheme -notin @('postgres', 'postgresql') -or $qaUri.Host -cne $qaPoolerHost -or $qaUri.Port -ne 6543 -or
         $qaUser -cne "$qaPilotRole.$qaSupabaseRef" -or $qaUri.Query.TrimStart('?').Split('&') -cnotcontains 'schema=qa_parallel_pilot') {
       throw 'Verify the QA pilot pooler, project, role and schema'
     }
     $env:DATABASE_URL = $qaSecret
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

4. קרן מוודאת שהרישום מופיע ב־`status`, שפקודת העצירה זמינה וש־`LOCAL_PATCH_PARALLEL_PAINTS=3`. היא מריצה באותו פרויקט את שלוש פקודות ההפעלה ופורסת שוב את אותו SHA עם מזהה הטיוטה. לאחר בדיקת הגנת הגישה היא מעלה תמונת פנים סינתטית מקומית המתאימה לפילטר, בוחרת חבילת עולם אחד ומשלימה תשלום מדומה באשף QA. העובד יוצר ובודק את הייחוס בעצמו מהתמונה הסינתטית.

   ```powershell
   npx vercel env update LOCAL_PATCH_PARALLEL_EMPIRICAL_BOUND production --value accepted --yes --scope $qaScope
   npx vercel env update LOCAL_PATCH_PARALLEL_HIDES production --value on --yes --scope $qaScope
   npx vercel env update GENERATION_ENABLED production --value on --yes --scope $qaScope
   ```

## מעקב ועצירה

קרן עוקבת לפי מזהה המשחק בלבד בעמוד מנהל QA ומריצה את `status` בין גלים. הפקודה מציגה את התקרה, החיוב, השארית ושריונים במצב `pending` או `unknown`. `holdReason` מציג עצירה בתקרה, עצירת מפעיל או חריגת ספק. `overrun` מציג מפתח בקשה, שריון והחיוב שהתקבל. הצלחה היא `READY` עם 27 הופעות. עצירה נקייה לפני `READY` בתקרה היא תוצאה מותרת. קרן יכולה למחוק את משחק הבדיקה מן הממשק לאחר התחשבנות. במקרה של חיוב לא ידוע או חריגה, גיא בודק את קבלת הספק לפני כל החלטה על חידוש ההרצה.

```powershell
Invoke-ParallelPilotQa status
```

קרן מפעילה את פקודת העצירה מיד כשיש חיוב בלתי מוסבר, מיצוי תקציב או בקשת עצירה. הרשומה נכתבת תחת נעילת ההקצאה ונבדקת גם לפני שליחה. היא מוודאת `stopped: true` ומשאירה את אותה פריסה פעילה לפיוס של בקשות שכבר יצאו. קרן מחכה ש־`pending` ירד לאפס, וגיא בודק כל חיוב `unknown` לפני מחיקה או החזרה לתצורת QA הרגילה. אחרי הפיוס קרן מכבה את שני הדגלים ואת `GENERATION_ENABLED` ופורסת שוב ל־QA.

```powershell
Invoke-ParallelPilotQa stop
Invoke-ParallelPilotQa status
```

אחרי שכל החיובים התפייסו מריצים את פקודות הכיבוי.

```powershell
npx vercel env update LOCAL_PATCH_PARALLEL_HIDES production --value off --yes --scope $qaScope
npx vercel env update LOCAL_PATCH_PARALLEL_EMPIRICAL_BOUND production --value off --yes --scope $qaScope
npx vercel env update GENERATION_ENABLED production --value off --yes --scope $qaScope
```

## חידוש משחק שנעצר

1. אחרי אישור גיא והסקירה, קרן משאירה את עצירת המפעיל פעילה ומוודאת ב־`status` שהמשחק רשום וש־`pending`, ‏`unknown` ו־`overruns` הם אפס. ערך אחר מצריך פיוס לפני החידוש. משתמשים באותו מזהה משחק ובאותה סכמה.
2. קרן מוודאת שהעותק נקי ונמצא ב־SHA החדש שאושר, ומאמתת את שני הפרויקטים כמו בשלב ההכנה. לפני הפריסה היא בודקת בפרויקט QA את מזהה המשחק, רוחב 3 ותקרת היום 400 סנט. אם דגלי ההפעלה כובו בזמן העצירה, היא מפעילה אותם לפי שלב 4 של הפריסה כשהעצירה עדיין פעילה. היא פורסת ל־`fra1`, מוודאת שהפריסה מוכנה, שאזור העובד הוא `fra1` ושכותרת `X-FindMe-Commit` של `/api/health` תואמת ל־SHA שאושר. רק אז היא מקדמת את הפריסה לדומיין QA. [דגל האזור של Vercel CLI](https://vercel.com/docs/cli/deploy#regions)

   ```powershell
   $reviewedSha = '<REVIEWED_SHA>'
   if ((git rev-parse HEAD) -ne $reviewedSha -or @(git status --porcelain).Count -ne 0) { throw 'Use the clean reviewed SHA' }
   Assert-ParallelPilotVercel
   npx vercel deploy --prod --skip-domain --archive=tgz --regions fra1 --env "APP_COMMIT=$reviewedSha" --scope $qaScope
   $qaDeployment = '<QA_DEPLOYMENT>'
   npx vercel inspect $qaDeployment --scope $qaScope
   # Verify the commit header, function region and access protection before promotion.
   npx vercel promote $qaDeployment --scope $qaScope
   ```

3. בפריסה החדשה קרן מאמתת שוב את שני הפרויקטים ומריצה `status`, ‏`resume` ואז `status`. הפקודה בודקת את החיובים תחת נעילת התקציב. אחרי החידוש קרן מוודאת `stopped: false` ועוקבת מאותה נקודה.

   ```powershell
   Invoke-ParallelPilotQa status
   Invoke-ParallelPilotQa resume
   Invoke-ParallelPilotQa status
   ```

הפקודות מבוססות על [Vercel deployment CLI](https://vercel.com/docs/cli/deploy), [Vercel environment CLI](https://vercel.com/docs/cli/env) ו־[Supabase MCP](https://supabase.com/docs/guides/ai-tools/mcp).
