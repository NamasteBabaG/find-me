"use client";

import { useRef, useState } from "react";
import { ConfirmDialog } from "@/ui/ConfirmDialog";
import { Icon } from "@/ui/Icon";

/**
 * A quiet way to delete from the family area: a grey text button (never red at rest, so it doesn't catch a child's
 * eye), then the question with a red "delete" and a neutral "cancel". The form posts only after the parent confirms.
 */
export function DeleteControl({ action, fields, label, title, lead, confirm, cancel, close, className }: {
  action: (form: FormData) => Promise<void>; fields: Record<string, string>;
  label: string; title: string; lead: string; confirm: string; cancel: string; close: string; className?: string;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  return <form ref={form} action={action} className={className ?? "family-delete"}>
    {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    <button type="button" className="family-manage family-delete__open" onClick={() => setOpen(true)}>
      <Icon name="trash" /><span>{label}</span>
    </button>
    <ConfirmDialog open={open} title={title} confirmLabel={confirm} cancelLabel={cancel} closeLabel={close} icon="question" danger
      pending={pending} onCancel={() => setOpen(false)} onConfirm={() => { setPending(true); form.current?.requestSubmit(); }}>
      {lead}
    </ConfirmDialog>
  </form>;
}
