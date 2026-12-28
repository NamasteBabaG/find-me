# מקור ההגעה של הזמנה

בכניסה לאתר מבחוץ (`/`, `/he`, `/en`, `/create` ועמודי המידע) נשמרת העוגייה `findme_arrival` ל־30 יום.
כשנוצרת הזמנה, הערך נבדק ונשמר איתה כרשומת `AuditLog` אחת: `action = 'order:acquisition'`, `entityType = 'Order'`, `entityId = Order.id`. אין שינוי סכימה.

## מה נשמר

`{ v, kind, platform, source, medium, campaign, referrer, arrivedOn }`

- `kind`: `campaign` (תיוג `utm_campaign`, מדיום ממומן או מזהה הקלקה של מודעה), `link`, `search`, `direct`.
- `platform`: `facebook`, `instagram`, `google` וכו׳, או `null` כשאינו מוכר.
- `referrer`: שם האתר המפנה בלבד. מזהי הקלקה (`fbclid`, `gclid`), כתובת מלאה ופרטים אישיים אינם נשמרים.
- קמפיין חדש מחליף את הקודם. אחרת נשאר הקישור או החיפוש הראשון. כניסה ישירה אינה מחליפה דבר.
- **הזמנה בלי רשומה היא ״לא ידוע״, לא ״ישיר״.** כך הזמנות ישנות, מי שכיבו מדידה, ביקורים מחוץ לישראל, דפדפן אחר או עוגייה שפגה.

## תיוג קמפיינים

`fbclid` מופיע בכל קישור מפייסבוק ולכן אינו מוכיח מודעה. מודעה בלי תיוג תירשם כ־`link` מפייסבוק. בשדה URL parameters במודעה:

```
utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}
```

קישור מוואטסאפ או ממייל בלי תיוג נראה לרוב כמו כניסה ישירה.

## קריאה מהלוח

```sql
select o.id, a."metaJson"::jsonb as arrival
from app."Order" o
left join app."AuditLog" a on a."entityType" = 'Order' and a."entityId" = o.id and a.action = 'order:acquisition';
```
