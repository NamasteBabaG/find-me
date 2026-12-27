import { PassportBook } from "@/ui/passport/PassportBook";
import { demoPassport } from "@/domain/passport/demo";
import { getDict, type Locale } from "@/i18n";

export function PassportDemo({ locale }: { locale: Locale }) {
  const copy = getDict(locale).travelPassport;
  return <section id="passport" data-header-tone="night" className="fm-section passport-demo band band--sky" aria-labelledby="passport-demo-title"><div className="fm-container"><header><h2 id="passport-demo-title">{copy.demoHeading}</h2><p>{copy.demoLead}</p></header><PassportBook book={demoPassport(locale)} mode="demo" /></div></section>;
}
