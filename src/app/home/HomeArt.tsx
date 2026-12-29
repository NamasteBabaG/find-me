import { GoldStar } from "@/game/components/GoldStar";
import { Icon, LogoEyes } from "@/ui/Icon";
import { Balloon, Dragon } from "@/ui/WorldEmblem";
import { CloudBank, FlightPath } from "../create/PrelaunchArt";

type Scene = "sky" | "night" | "flight" | "mobile" | "present" | "ask" | "goodbye";

function Mark() {
  return <span className="tile"><LogoEyes /></span>;
}

function Clouds({ layer }: { layer: "rear" | "front" }) {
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
  </>;
}

export function Joy({ which }: { which: Scene }) {
  return (
    <div className={`joy j-${which}`} aria-hidden="true">
      {which === "ask" || which === "present" ? <Mark /> : (
        <div className="j-layer">
          {which === "sky" && <><Clouds layer="rear" /><Clouds layer="front" /></>}
          {which === "night" && <Night />}
          {(which === "flight" || which === "goodbye" || which === "mobile") && (
            <div className="friend fly"><FlightPath /><Mark /><CloudBank /></div>
          )}
        </div>
      )}
    </div>
  );
}
