import { GoldStar } from "@/game/components/GoldStar";
import { Icon, LogoEyes } from "@/ui/Icon";
import { Balloon, Dragon } from "@/ui/WorldEmblem";
import { CloudBank, FlightPath } from "../create/PrelaunchArt";
import { Island } from "./PlaceEmblem";

type Scene = "sky" | "night" | "shore" | "flight" | "mobile" | "present" | "ask" | "goodbye";

function Mark() {
  return <span className="tile"><LogoEyes /></span>;
}

function Clouds({ layer }: { layer: "rear" | "front" | "mist" }) {
  return <div className={`banks ${layer}`}>{Array.from({ length: 5 }, (_, i) => <CloudBank key={i} />)}</div>;
}

const stars = [
  [5, 16, 2.5], [27, 13, 2.6], [72, 18, 1.8], [92, 27, 3.7], [7, 50, 3],
  [23, 74, 4], [88, 65, 2.7], [80, 79, 1.6], [32, 6, 1.4], [97, 53, 1.9],
];

function Night() {
  return <>
    <div className="friend dream"><Icon name="crown" /><Mark /><CloudBank /></div>
    <span className="deco" style={{ left: "82%", top: "10%", width: "6%", transform: "rotate(10deg)" }}>
      <svg className="world-emblem world-emblem--journey" viewBox="58 15 44 63"><Balloon /></svg>
    </span>
    <span className="deco" style={{ left: "81%", top: "11%", width: "10%", transform: "rotate(-12deg)" }}>
      <svg className="world-emblem world-emblem--kingdom" viewBox="14 9 54 42"><Dragon /></svg>
    </span>
    {stars.map(([x, y, size], i) => (
      <span className="deco" key={i} style={{ left: `${x}%`, top: `${y}%`, width: `${size}%` }}>
        {i % 3 ? <Icon name="sparkle" /> : <GoldStar />}
      </span>
    ))}
    <Clouds layer="mist" /><Clouds layer="front" />
  </>;
}

function Shore() {
  return <>
    <div className="isle"><Island /></div>
    <div className="sail"><Mark /></div>
    {Array.from({ length: 4 }, (_, i) => (
      <svg key={i} viewBox="14 82 92 20" preserveAspectRatio="none">
        <path d="M14 94c14-5 30-7 44-4s30 6 48 1V102a8 8 0 0 1-8 8H22a8 8 0 0 1-8-8z" fill="currentColor" />
      </svg>
    ))}
  </>;
}

export function Joy({ which }: { which: Scene }) {
  return (
    <div className={`joy j-${which}`} aria-hidden="true">
      {which === "ask" || which === "present" ? <Mark /> : (
        <div className="j-layer">
          {which === "sky" && <><Clouds layer="rear" /><Clouds layer="front" /></>}
          {which === "night" && <Night />}
          {which === "shore" && <Shore />}
          {(which === "flight" || which === "goodbye" || which === "mobile") && (
            <div className="friend fly"><FlightPath /><Mark /><CloudBank /></div>
          )}
        </div>
      )}
    </div>
  );
}
