"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FamilyFriendSharing } from "@/ui/friends/FamilyFriendSharing";
import { FriendDialog } from "@/ui/friends/FriendDialog";
import { Icon, type IconName } from "@/ui/Icon";
import { shareLinkAction } from "@/app/library/actions";
import "@/ui/friends/friends.css";

export interface ParentToolsCopy {
  /** The list's name for a screen reader: "For parents: {name}'s adventure". */
  list: string;
  /** The one share row. */
  share: string;
  sheetTitle: string;
  game: { title: string; text: string; preparing: string; shareTitle: string; shareText: string; copied: string; copyFailed: string; linkAria: string };
  friends: { title: string; text: string };
  passport: { title: string; text: string };
  settings: string;
  manage: string;
}

export interface ParentToolsFriends {
  worlds: Array<{ slug: string; name: string }>;
  initialOpen: boolean;
  initialWorld?: string;
}

function Option({ icon, tone, title, text }: { icon: IconName; tone: string; title: string; text: string }) {
  return <>
    <span className={`share-option__icon share-option__icon--${tone}`} aria-hidden><Icon name={icon} /></span>
    <span className="share-option__text"><strong>{title}</strong><span>{text}</span></span>
  </>;
}

/**
 * The parent's rows under a ready adventure. Sharing is one row: it opens a sheet with the three things a family
 * can send — the game itself, an invitation for friends to search, and the passport — each saying what the person
 * on the other end gets (Guy, 2026-12-01: three share entries in three places became one button). Who found the
 * child and the game's own settings stay rows of their own.
 */
export function ParentTools({ gameId, childId, copy, friends }: { gameId: string; childId: string; copy: ParentToolsCopy; friends?: ParentToolsFriends }) {
  const [sheet, setSheet] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(Boolean(friends?.initialOpen));
  const [link, setLink] = useState<{ state: "idle" | "loading" | "ready" | "missing"; url?: string }>({ state: "idle" });
  const [note, setNote] = useState<"copied" | "failed" | null>(null);
  const shareRow = useRef<HTMLButtonElement>(null);
  const requested = useRef(false);

  // The link is read once, when the sheet first opens, so "Send" can hand it to the phone's share sheet inside the
  // same tap (a share started after a network wait loses the tap and Safari refuses it).
  useEffect(() => {
    if (!sheet || requested.current) return;
    requested.current = true;
    setLink({ state: "loading" });
    shareLinkAction(gameId)
      .then(result => setLink(result.url ? { state: "ready", url: result.url } : { state: "missing" }))
      .catch(() => setLink({ state: "missing" }));
  }, [sheet, gameId]);

  const close = () => { setSheet(false); setNote(null); shareRow.current?.focus(); };
  const copyLink = async (url: string) => {
    try { await navigator.clipboard.writeText(url); setNote("copied"); } catch { setNote("failed"); }
  };
  const sendGame = async () => {
    if (link.state !== "ready" || !link.url) return;
    setNote(null);
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: copy.game.shareTitle, text: copy.game.shareText, url: link.url });
        close();
      } catch (error) {
        if ((error as { name?: string } | null)?.name !== "AbortError") await copyLink(link.url);
      }
      return;
    }
    await copyLink(link.url);
  };
  const inviteFriends = () => { setSheet(false); setNote(null); setFriendsOpen(true); };

  const game: ReactNode = <Option icon="link" tone="sun" title={copy.game.title} text={link.state === "loading" ? copy.game.preparing : copy.game.text} />;

  return <>
    <ul className="parent-tools" aria-label={copy.list}>
      <li>
        <button ref={shareRow} type="button" className="parent-tool parent-tool--share" aria-haspopup="dialog" onClick={() => setSheet(true)}>
          <Icon name="share" /><span className="parent-tool__label">{copy.share}</span>
        </button>
      </li>
      {friends ? <li className="parent-tools__friends">
        <FamilyFriendSharing gameId={gameId} worlds={friends.worlds} initialOpen={friends.initialOpen} initialWorld={friends.initialWorld}
          trigger={false} open={friendsOpen} onOpenChange={setFriendsOpen} />
      </li> : null}
      <li><Link href={`/library/${gameId}`} className="parent-tool"><Icon name="pencil" /><span className="parent-tool__label">{copy.manage}</span></Link></li>
    </ul>
    {sheet ? <FriendDialog open title={copy.sheetTitle} onClose={close}>
      <ul className="share-sheet">
        <li>{link.state === "missing"
          ? <Link href={`/library/${gameId}#share`} className="share-option">{game}</Link>
          : <button type="button" className="share-option" onClick={() => void sendGame()} disabled={link.state !== "ready"} aria-busy={link.state === "loading"}>{game}</button>}
        </li>
        {friends ? <li><button type="button" className="share-option" onClick={inviteFriends}><Option icon="family" tone="sea" title={copy.friends.title} text={copy.friends.text} /></button></li> : null}
        <li><Link href={`/family/${childId}/passport?share=1`} className="share-option"><Option icon="book" tone="lavender" title={copy.passport.title} text={copy.passport.text} /></Link></li>
      </ul>
      {note === "copied" ? <p className="share-sheet__note" role="status">{copy.game.copied}</p> : null}
      {note === "failed" && link.url ? <div className="share-sheet__manual">
        <p className="fm-small" role="alert">{copy.game.copyFailed}</p>
        <input className="fm-input" dir="ltr" value={link.url} readOnly autoFocus onFocus={event => event.currentTarget.select()} aria-label={copy.game.linkAria} />
      </div> : null}
      <Link href={`/library/${gameId}#share`} className="share-sheet__settings">{copy.settings}<span className="fm-btn__arrow" aria-hidden>➜</span></Link>
    </FriendDialog> : null}
  </>;
}
