// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, waitFor, within, type RenderResult } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/client";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";
import { SearchLevelChoice } from "../SearchLevelChoice";
import { NameForm } from "../NameForm";

const action = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })));
vi.mock("../actions", () => ({ saveNameAction: action }));
beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function Controlled({ initial = null as "explorers" | "detectives" | null }) {
  const [value, setValue] = React.useState(initial);
  return <SearchLevelChoice value={value} onChange={setValue} />;
}

describe("the two cards", () => {
  it("are one named group of two radios, with nothing chosen for the parent", () => {
    const view = render(<I18nProvider locale="en" dict={en}><Controlled /></I18nProvider>);
    const group = view.getByRole("group", { name: en.create.level.title });
    const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(2);
    expect(radios.map(radio => radio.checked)).toEqual([false, false]);
    expect(within(group).getByRole("radio", { name: /Explorers A gentle search for little ones/ })).toBeTruthy();
    expect(within(group).getByRole("radio", { name: /Detectives More details, more challenge/ })).toBeTruthy();
  });

  it("the whole card chooses, and the choice is not shown by colour alone", () => {
    const view = render(<I18nProvider locale="en" dict={en}><Controlled /></I18nProvider>);
    const detectives = view.getByRole("radio", { name: /Detectives/ }) as HTMLInputElement;
    const card = detectives.closest("label")!;
    fireEvent.click(card.querySelector(".level-card__line")!);
    expect(detectives.checked).toBe(true);
    expect(card.classList.contains("fm-card--selected")).toBe(true);
    expect(card.querySelector(".level-card__check")).toBeTruthy();
    expect((view.getByRole("radio", { name: /Explorers/ }) as HTMLInputElement).checked).toBe(false);
  });

  it.each(["en", "he"] as const)("describes search challenge without age labels in %s", locale => {
    const dict = locale === "he" ? he : en;
    const view = render(<I18nProvider locale={locale} dict={dict}><Controlled /></I18nProvider>);
    const group = view.getByRole("group", { name: dict.create.level.title });
    for (const level of ["explorers", "detectives"] as const) {
      expect(within(group).getByRole("radio", { name: `${dict.create.level[level].name} ${dict.create.level[level].line}` })).toBeTruthy();
    }
    expect(group.textContent).not.toMatch(/Ages?\s*\d|גילאי|מומלץ לגיל|Suits age/);
  });

  it("keeps the chosen challenge and its copy independent of exact age", () => {
    const view = render(<I18nProvider locale="he" dict={he}><NameForm initialName="Synthetic" initialAge={9} initialLevel="explorers" levelChoice /></I18nProvider>);
    const group = view.getByRole("group", { name: he.create.level.title });
    const copy = group.textContent;
    fireEvent.change(view.getByLabelText(he.create.name.ageLabel), { target: { value: "4" } });
    expect((view.getByRole("radio", { name: /מגלים/ }) as HTMLInputElement).checked).toBe(true);
    expect(group.textContent).toBe(copy);
    expect((view.getByLabelText(he.create.name.ageLabel) as HTMLSelectElement).value).toBe("4");
  });
});

describe("the name step", () => {
  const props = { initialName: "", initialAge: null };
  it("is unchanged while the cards are not asked", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm {...props} /></I18nProvider>);
    expect(view.queryAllByRole("radio")).toHaveLength(0);
    expect(view.container.querySelector(".create__child-fields--level")).toBeNull();
  });

  it("reads name, path, then exact age, and answers a missing path on the spot", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm {...props} levelChoice /></I18nProvider>);
    const name = view.getByLabelText(en.create.name.label), group = view.getByRole("group", { name: en.create.level.title }), age = view.getByLabelText(en.create.name.ageLabel);
    expect(name.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(group.compareDocumentPosition(age) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(name, { target: { value: "Synthetic" } });
    fireEvent.change(age, { target: { value: "8" } });
    fireEvent.submit(name.closest("form")!);
    expect(view.getByRole("alert").textContent).toBe(en.errors.SEARCH_LEVEL_REQUIRED);
    expect(action).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(view.getAllByRole("radio")[0]);
    fireEvent.click(view.getByRole("radio", { name: /Explorers/ }));
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("restores a saved path", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm {...props} levelChoice initialLevel="detectives" /></I18nProvider>);
    expect((view.getByRole("radio", { name: /Detectives/ }) as HTMLInputElement).checked).toBe(true);
  });
});

// Choosing another child than the continued draft's starts a new draft on save, which
// follows a new draft's terms. The form shows those terms, never the old draft's.
describe("changing the child of a saved draft", () => {
  const family = [{ id: "old-child", displayName: "Synthetic old" }, { id: "new-child", displayName: "Synthetic new" }];
  /** The first child's draft, saved before the cards; a new draft would be asked. */
  const legacy = { initialName: "Synthetic old", initialAge: 8, children: family, initialChildId: "old-child",
    draftChild: { familyChildId: "old-child" }, levelChoice: false, freshLevelChoice: true, initialLevel: null };
  const choose = (view: RenderResult, id: string) => fireEvent.change(view.container.querySelector('select[name="familyChildId"]')!, { target: { value: id } });
  const age = (view: RenderResult, years: string) => fireEvent.change(view.getByLabelText(en.create.name.ageLabel), { target: { value: years } });
  const submit = (view: RenderResult) => fireEvent.click(view.container.querySelector('.create__actions button[type="submit"]')!);
  const sent = async () => {
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const data = (action.mock.calls[0] as unknown as [unknown, FormData])[1];
    return { familyChildId: data.get("familyChildId"), name: data.get("name"), searchLevel: data.get("searchLevel"), ageYears: data.get("ageYears") };
  };

  it.each([["another saved child", "new-child"], ["a new child", ""]])("asks for %s's new adventure, with nothing chosen, and sends the answer", async (_label, id) => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm {...legacy} /></I18nProvider>);
    expect(view.queryAllByRole("radio")).toHaveLength(0);
    choose(view, id);
    expect((view.getAllByRole("radio") as HTMLInputElement[]).map(radio => radio.checked)).toEqual([false, false]);
    if (!id) fireEvent.change(view.getByLabelText(en.create.name.label), { target: { value: "Synthetic third" } });
    age(view, "8");
    submit(view);
    expect(view.getByRole("alert").textContent).toBe(en.errors.SEARCH_LEVEL_REQUIRED);
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("radio", { name: /Explorers/ }));
    submit(view);
    expect(await sent()).toEqual({ familyChildId: id, name: id ? "Synthetic new" : "Synthetic third", searchLevel: "explorers", ageYears: "8" });
  });

  it("returning to the draft's own child puts its terms back: no cards, the legacy meaning", async () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm {...legacy} /></I18nProvider>);
    choose(view, "new-child");
    fireEvent.click(view.getByRole("radio", { name: /Detectives/ }));
    choose(view, "old-child");
    expect(view.queryAllByRole("radio")).toHaveLength(0);
    age(view, "8");
    submit(view);
    expect(await sent()).toEqual({ familyChildId: "old-child", name: "Synthetic old", searchLevel: null, ageYears: "8" });
  });

  it("never carries a saved path to another child, and restores it with its own child", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm {...legacy} levelChoice initialLevel="detectives" /></I18nProvider>);
    const checked = () => (view.getAllByRole("radio") as HTMLInputElement[]).map(radio => radio.checked);
    expect(checked()).toEqual([false, true]);
    choose(view, "new-child");
    expect(checked()).toEqual([false, false]);
    choose(view, "old-child");
    expect(checked()).toEqual([false, true]);
  });

  it("follows the server when the choice is off: no cards for another child, and nothing holds the form back", async () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm {...legacy} freshLevelChoice={false} /></I18nProvider>);
    choose(view, "new-child");
    expect(view.queryAllByRole("radio")).toHaveLength(0);
    age(view, "6");
    submit(view);
    expect(await sent()).toEqual({ familyChildId: "new-child", name: "Synthetic new", searchLevel: null, ageYears: "6" });
  });

  it("keeps a new child's typed name across switches", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm {...legacy} /></I18nProvider>);
    const name = () => (view.getByLabelText(en.create.name.label) as HTMLInputElement).value;
    choose(view, "");
    fireEvent.change(view.getByLabelText(en.create.name.label), { target: { value: "Synthetic third" } });
    choose(view, "new-child");
    expect(name()).toBe("Synthetic new");
    choose(view, "");
    expect(name()).toBe("Synthetic third");
    expect(view.getAllByRole("radio")).toHaveLength(2);
  });
});

describe("immutable source family choices", () => {
  it.each(["explorers", "detectives"] as const)("offers only the continued %s family", level => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm initialName="Synthetic" initialAge={8}
      levelChoice initialLevel={level} allowedLevels={[level]} /></I18nProvider>);
    const radios = view.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(1); expect(radios[0]!.value).toBe(level); expect(radios[0]!.checked).toBe(true);
  });
  it("ticks the only offered path for a new draft, so the parent is never asked to choose between one", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm initialName="Synthetic" initialAge={8}
      levelChoice allowedLevels={["explorers"]} /></I18nProvider>);
    const radios = view.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(1); expect(radios[0]!.checked).toBe(true);
  });
  it("does not submit an incompatible saved choice that is absent from the server's allowed family", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm initialName="Synthetic" initialAge={8}
      levelChoice initialLevel="detectives" allowedLevels={["explorers"]} /></I18nProvider>);
    fireEvent.submit(view.container.querySelector("form")!);
    expect(view.getByRole("alert").textContent).toBe(en.errors.SEARCH_LEVEL_REQUIRED);
    expect(action).not.toHaveBeenCalled();
  });
  it("a different child's fresh adventure uses fresh choices and returning restores the original family", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm initialName="Synthetic" initialAge={8}
      children={[{ id: "synthetic-first", displayName: "Synthetic first" }, { id: "synthetic-second", displayName: "Synthetic second" }]}
      initialChildId="synthetic-first" draftChild={{ familyChildId: "synthetic-first" }}
      levelChoice freshLevelChoice initialLevel="explorers" allowedLevels={["explorers"]} freshAllowedLevels={["explorers", "detectives"]} /></I18nProvider>);
    const select = view.container.querySelector('select[name="familyChildId"]')!;
    expect(view.getAllByRole("radio")).toHaveLength(1);
    fireEvent.change(select, { target: { value: "synthetic-second" } });
    expect((view.getAllByRole("radio") as HTMLInputElement[]).map(r => r.checked)).toEqual([false, false]);
    fireEvent.change(select, { target: { value: "synthetic-first" } });
    expect(view.getAllByRole("radio")).toHaveLength(1);
    expect((view.getByRole("radio") as HTMLInputElement).checked).toBe(true);
  });
  it("a withdrawn sealed family explains the unavailable path and exposes a fresh-adventure link", () => {
    const view = render(<I18nProvider locale="en" dict={en}><NameForm initialName="Synthetic" initialAge={8}
      levelChoice initialLevel="detectives" allowedLevels={[]} /></I18nProvider>);
    expect(view.queryAllByRole("radio")).toHaveLength(0);
    expect(view.getByRole("alert").textContent).toContain(en.errors.SEARCH_LEVEL_UNAVAILABLE);
    expect(view.getByRole("link", { name: en.worldPurchase.start }).getAttribute("href")).toBe("/create?fresh=1");
    expect((view.container.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
  });
});
