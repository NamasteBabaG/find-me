import Image from "next/image";
import type { Dictionary } from "@/i18n/dictionaries/en";
import { Reveal } from "./Reveal";

/** Three more computer-made children, drawn by the product's own engine: photo, character, hide. */
const MORE_CHILDREN = ["carnival", "forest", "sydney"] as const;

export function MoreChildren({ t }: { t: Dictionary }) {
  const tr = t.home.transform;
  return (
    <section id="children" data-header-tone="white" className="kids-sec band band--white" aria-labelledby="kids-title">
      <div className="fm-container">
        <Reveal className="tf-more">
          <h2 id="kids-title">{tr.more.title}</h2>
          <p className="fm-lead">{tr.more.lead}</p>
          {/* Focusable so a keyboard can scroll the phone row too. */}
          <ul className="tf-more__list" tabIndex={0} aria-labelledby="kids-title">
            {MORE_CHILDREN.map(key => {
              const child = tr.more.children[key];
              return (
                <li key={key} className="tf-kid">
                  <div className="tf-kid__faces">
                    <Image src={`/home/likeness/${key}-photo.webp`} alt={child.photo} width={400} height={400} sizes="160px" />
                    <span className="fm-btn__arrow" aria-hidden />
                    <Image src={`/home/likeness/${key}-character.webp`} alt={child.character} width={400} height={400} sizes="160px" />
                  </div>
                  <Image className="tf-kid__scene" src={`/home/likeness/${key}-scene.webp`} alt={child.scene} width={700} height={560} sizes="(max-width: 760px) 82vw, 360px" />
                  <p className="tf-kid__place">{child.place}</p>
                </li>
              );
            })}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}
