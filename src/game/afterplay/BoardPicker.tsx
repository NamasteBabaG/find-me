"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { Picture } from "@/domain/game/afterplay";
import { Icon } from "@/ui/Icon";

/** Chooses a picture by looking at it. Focus stays on the button; the arrows move a marked option. */
export function BoardPicker({
  boards,
  index,
  label,
  disabled,
  onChange,
}: {
  boards: Picture[];
  index: number;
  label: string;
  disabled?: boolean;
  onChange: (index: number) => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [marked, setMarked] = useState(index);
  const expanded = open && !disabled;

  useEffect(() => {
    if (!expanded) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded]);
  useEffect(() => {
    // On a short screen the open list can start below the fold.
    if (expanded) list.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);
  useEffect(() => {
    if (expanded) list.current?.children[marked]?.scrollIntoView?.({ block: "nearest" });
  }, [expanded, marked]);

  const show = () => {
    setMarked(index);
    setOpen(true);
  };
  const choose = (next: number) => {
    setOpen(false);
    if (next !== index) onChange(next);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!expanded) {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      show();
      return;
    }
    const last = boards.length - 1;
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    if (e.key === "ArrowDown") setMarked(Math.min(last, marked + 1));
    else if (e.key === "ArrowUp") setMarked(Math.max(0, marked - 1));
    else if (e.key === "Home") setMarked(0);
    else if (e.key === "End") setMarked(last);
    else if (e.key === "Enter" || e.key === " ") choose(marked);
    else if (e.key === "Escape") setOpen(false);
    else return;
    // Also keeps Escape from closing the whole games window around the list.
    e.preventDefault();
  };

  return (
    <div
      className="ap-choice"
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        role="combobox"
        className="fm-btn fm-btn--kid fm-btn--secondary ap-choice__button"
        aria-label={`${label}: ${boards[index]!.title}`}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-activedescendant={expanded ? `${id}-${marked}` : undefined}
        disabled={disabled}
        onClick={() => (expanded ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        <b className="ap-choice__number">{index + 1}</b>
        <span>{boards[index]!.title}</span>
        <Icon name="chevron" />
      </button>
      {expanded && (
        // Pressing inside the list must not take the focus away from the button.
        <ul
          className="ap-choice__list"
          id={id}
          ref={list}
          role="listbox"
          aria-label={label}
          onMouseDown={(e) => e.preventDefault()}
        >
          {boards.map((board, i) => (
            <li
              key={board.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === index}
              data-marked={i === marked}
              onPointerMove={() => i !== marked && setMarked(i)}
              onClick={() => choose(i)}
            >
              <img src={board.thumb} alt="" loading="lazy" draggable={false} />
              <b className="ap-choice__number">{i === index ? <Icon name="check" /> : i + 1}</b>
              <span>{board.title}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
