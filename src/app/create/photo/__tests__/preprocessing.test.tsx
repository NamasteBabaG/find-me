// @vitest-environment jsdom
import React from "react";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { validFaceSelection } from "@/domain/generation/child-image-policy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { PHOTO_REFUSALS, PhotoUploader } from "../PhotoUploader";
import { I18nProvider } from "@/i18n/client";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";
import type { Dictionary } from "@/i18n/dictionaries/en";
import { navigateToSavedStep } from "../../saved-step-navigation";
vi.mock("../../saved-step-navigation", () => ({ navigateToSavedStep: vi.fn() }));
// The real finder runs MediaPipe in the browser; here it answers what each test says.
const finder = vi.hoisted(() => ({ find: vi.fn(async (): Promise<{ x: number; y: number; width: number; height: number } | null> => null) }));
vi.mock("../face-finder", () => ({ warmFaceFinder: vi.fn(async () => null), findFace: finder.find }));
const router = vi.hoisted(() => ({ push: vi.fn(), prefetch: vi.fn() }));
const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
vi.mock("next/navigation", () => ({ useRouter: () => router }));
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => ({ ok: true }) }));
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 100, height: 100, close: vi.fn() }));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks();
  if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});
it.each(["draw", "encode", "network"])("reports %s failure correctly and releases the upload button", async kind => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: () => { if (kind === "draw") throw Error("synthetic decode failure"); } }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => {
    if (kind === "encode") throw Error("synthetic encoder failure");
    callback(new Blob(["synthetic"], { type: "image/jpeg" }));
  });
  if (kind === "network") vi.mocked(fetch).mockRejectedValue(Error("synthetic network failure"));
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} /></I18nProvider>);
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["synthetic"], "sample.png", { type: "image/png" })] } });
  const img = view.container.querySelector(".cropper img")!;
  Object.defineProperties(img, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
  fireEvent.load(img);
  fireEvent.click(view.getByRole("checkbox"));
  fireEvent.click(view.getByRole("button", { name: new RegExp(en.create.photo.confirm) }));
  await waitFor(() => expect(view.getByText(kind === "network" ? en.create.photo.network : en.create.photo.unreadable)).toBeTruthy());
  expect((view.getByRole("button", { name: new RegExp(en.create.photo.confirm) }) as HTMLButtonElement).disabled).toBe(false);
  if (kind !== "network") expect(fetch).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(navigateToSavedStep).not.toHaveBeenCalled();
});

it("never warms a guarded step before upload and navigates once only after storage succeeds", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["synthetic"], { type: "image/jpeg" })));
  let finish!: (result: Response) => void;
  vi.mocked(fetch).mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));
  const nextHref = "/creating/synthetic-paid-game";
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} nextHref={nextHref} /></I18nProvider>);
  expect(router.prefetch).not.toHaveBeenCalled();
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["synthetic"], "sample.png", { type: "image/png" })] } });
  const img = view.container.querySelector(".cropper img")!;
  Object.defineProperties(img, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
  fireEvent.load(img);
  fireEvent.click(view.getByRole("checkbox"));
  const button = view.getByRole("button", { name: new RegExp(en.create.photo.confirm) });
  fireEvent.click(button);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(navigateToSavedStep).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(fetch).toHaveBeenCalledTimes(1);
  finish(new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } }));
  await waitFor(() => expect(navigateToSavedStep).toHaveBeenCalledExactlyOnceWith(nextHref));
  expect(router.push).not.toHaveBeenCalled();
});

it("asks for any image so Android opens the gallery, and refuses HEIC on the spot", () => {
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} /></I18nProvider>);
  const input = view.container.querySelector('input[type="file"]')!;
  // An explicit MIME list makes Chrome on Android show Camera/Camcorder/Files instead of the gallery.
  expect(input.getAttribute("accept")).toBe("image/*");
  fireEvent.change(input, { target: { files: [new File(["synthetic"], "sample.heic", { type: "image/heic" })] } });
  expect(view.getByText(en.create.photo.badType)).toBeTruthy();
  expect(view.container.querySelector(".cropper img")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("redirects a stale upload tab to its fresh, prefilled wizard rather than asking for a different photo", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["synthetic"], { type: "image/jpeg" })));
  vi.mocked(fetch).mockResolvedValue(Response.json({ ok: false, code: "PHOTO_DRAFT_OUTDATED" }, { status: 422 }));
  const restartHref = "/create?draft=synthetic-old-draft&fresh=1";
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} restartHref={restartHref} /></I18nProvider>);
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["synthetic"], "sample.png", { type: "image/png" })] } });
  const img = view.container.querySelector(".cropper img")!;
  Object.defineProperties(img, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
  fireEvent.load(img);
  fireEvent.click(view.getByRole("checkbox"));
  fireEvent.click(view.getByRole("button", { name: new RegExp(en.create.photo.confirm) }));
  await waitFor(() => expect(navigateToSavedStep).toHaveBeenCalledExactlyOnceWith(restartHref));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(view.queryByText(en.errors.UNREADABLE!)).toBeNull();
});

it("resumes a saved paid-game photo through its supplied route, not the new-order package step", () => {
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto rejectedCode={null} nextHref="/creating/synthetic-paid-game" /></I18nProvider>);
  expect(view.getByRole("link", { name: new RegExp(en.common.continue) }).getAttribute("href")).toBe("/creating/synthetic-paid-game");
  expect(router.prefetch).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});


it.each([["he", he, false], ["en", en, true]] as const)(
  "requires a real subregion only on the pinned %s QA form and keeps the browser JPEG unchanged", async (locale, dict, found) => {
    const source = await sharp({ create: { width: 480, height: 480, channels: 3, background: "#9d50ed" } }).png().toBuffer();
    // jsdom has no canvas codec. Supply an actual synthetic JPEG as the
    // browser encoder result. Browser-specific hashes are measured separately.
    const encoded = await sharp(source).jpeg({ quality: 92 }).toBuffer();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 480, height: 480, close: vi.fn() }));
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(320);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb =>
      cb(new Blob([Uint8Array.from(encoded)], { type: "image/jpeg" })));
    finder.find.mockResolvedValueOnce(found ? { x: 110, y: 90, width: 260, height: 260 } : null);
    const view = render(<I18nProvider locale={locale} dict={dict}>
      <PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} requireFaceCrop />
    </I18nProvider>);
    fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: {
      files: [new File([Uint8Array.from(source)], "synthetic.png", { type: "image/png" })] } });
    const img = view.container.querySelector(".cropper img")!;
    Object.defineProperties(img, { naturalWidth: { value: 480 }, naturalHeight: { value: 480 } });
    fireEvent.load(img);
    await view.findByText(dict.create.photo.cropRequired);
    fireEvent.click(view.getByRole("checkbox"));
    const submit = view.getByRole("button", { name: new RegExp(dict.create.photo.confirm) }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(fetch).not.toHaveBeenCalled();
    const slider = view.getByRole("slider");
    fireEvent.change(slider, { target: { value: "1.6" } });
    expect(submit.disabled).toBe(false);
    expect(view.queryByText(dict.create.photo.cropRequired)).toBeNull();
    fireEvent.click(submit);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(encode).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.92);
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe("/api/drafts/photo");
    const form = init!.body as FormData;
    expect(form.get("consent")).toBe("1");
    const crop = JSON.parse(String(form.get("crop")));
    expect(validFaceSelection(crop)).toBe(true);
    expect(crop.w).toBeCloseTo(1 / 1.6);
    const upload = form.get("file") as File;
    expect(upload.type).toBe("image/jpeg");
    const bytes = await new Promise<Buffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(Buffer.from(reader.result as ArrayBuffer));
      reader.readAsArrayBuffer(upload);
    });
    const digest = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");
    expect(digest(bytes)).toEqual(digest(encoded));
    expect(digest(bytes)).not.toEqual(digest(source));
  });

it("frames a found face by itself: centred, with room for hair, and sends that crop", async () => {
  finder.find.mockResolvedValueOnce({ x: 300, y: 300, width: 200, height: 200 });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(320);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["synthetic"], { type: "image/jpeg" })));
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} /></I18nProvider>);
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["synthetic"], "sample.png", { type: "image/png" })] } });
  const img = view.container.querySelector(".cropper img") as HTMLImageElement;
  Object.defineProperties(img, { naturalWidth: { value: 800 }, naturalHeight: { value: 1000 } });
  fireEvent.load(img);
  await waitFor(() => expect(view.container.querySelector(".cropper--found")).toBeTruthy());
  // No manual controls needed: "Adjust" stays closed.
  expect((view.container.querySelector("#cropper-zoom") as HTMLElement).hidden).toBe(true);
  fireEvent.click(view.getByRole("checkbox"));
  fireEvent.click(view.getByRole("button", { name: new RegExp(en.create.photo.confirm) }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const crop = JSON.parse(String((vi.mocked(fetch).mock.calls[0]![1]!.body as FormData).get("crop")));
  expect(crop.x + crop.w / 2).toBeCloseTo(0.5);
  expect(crop.y + crop.h / 2).toBeCloseTo(0.37);
  expect(crop.w).toBeCloseTo((200 * 2.5) / 800);
});

const pickAndConfirm = async (view: ReturnType<typeof render>, dict: Dictionary) => {
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["synthetic"], "sample.png", { type: "image/png" })] } });
  const img = view.container.querySelector(".cropper img")!;
  Object.defineProperties(img, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
  fireEvent.load(img);
  fireEvent.click(view.getByRole("checkbox"));
  fireEvent.click(view.getByRole("button", { name: new RegExp(dict.create.photo.confirm) }));
};

describe.each<["en" | "he", Dictionary]>([["en", en], ["he", he]])("a refused photo (%s)", (locale, dict) => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["synthetic"], { type: "image/jpeg" })));
  });

  it.each(PHOTO_REFUSALS)("%s: its own card beside the photo, and no way on but another photo", async code => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ ok: false, code, reason: "synthetic" }), { status: 422, headers: { "content-type": "application/json" } }));
    const view = render(<I18nProvider locale={locale} dict={dict}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} /></I18nProvider>);
    await pickAndConfirm(view, dict);
    const card = await waitFor(() => { const el = view.container.querySelector<HTMLElement>(".refusal"); if (!el) throw Error("no refusal card yet"); return el; });
    expect(card.querySelector("h2")!.textContent).toBe(dict.create.photo.refusal.titles[code]);
    expect(card.querySelector(".refusal__reason")!.textContent).toBe(dict.errors[code]);
    expect(card.querySelector(".refusal__good")!.textContent).toBe(dict.create.photo.refusal.good);
    // Beside the photo, which stays in its circle.
    expect(view.container.querySelector(".uploader__stage + .refusal")).toBe(card);
    expect(view.container.querySelector(".cropper--refused img")).toBeTruthy();
    // A hard stop: no consent, no confirm, nothing to continue to. The one primary action picks another file.
    expect(view.queryByRole("button", { name: new RegExp(dict.create.photo.confirm) })).toBeNull();
    expect(view.queryByRole("checkbox")).toBeNull();
    expect(view.queryByRole("link", { name: new RegExp(dict.create.photo.next) })).toBeNull();
    const another = card.querySelector("label.fm-btn")!;
    expect(another.textContent).toBe(dict.create.photo.refusal.another);
    expect(another.querySelector('input[type="file"]')).toBeTruthy();
    expect(fetch).toHaveBeenCalledOnce();
    expect(navigateToSavedStep).not.toHaveBeenCalled();
  });

  it("gives the confirm step back only for a newly chosen photo", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ ok: false, code: "ADULT_FACE" }), { status: 422, headers: { "content-type": "application/json" } }));
    const view = render(<I18nProvider locale={locale} dict={dict}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} /></I18nProvider>);
    await pickAndConfirm(view, dict);
    const card = await waitFor(() => { const el = view.container.querySelector<HTMLElement>(".refusal"); if (!el) throw Error("no refusal card yet"); return el; });
    fireEvent.change(card.querySelector('input[type="file"]')!, { target: { files: [new File(["other"], "other.png", { type: "image/png" })] } });
    expect(view.container.querySelector(".refusal")).toBeNull();
    expect(view.getByRole("button", { name: new RegExp(dict.create.photo.confirm) })).toBeTruthy();
  });

  it("shows a refusal saved on the draft over the empty slot, with no saved photo to continue from", () => {
    const view = render(<I18nProvider locale={locale} dict={dict}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode="MULTIPLE_FACES" /></I18nProvider>);
    expect(view.container.querySelector(".refusal")!.getAttribute("role")).toBe("alert");
    expect(view.container.querySelector(".refusal h2")?.textContent).toBe(dict.create.photo.refusal.titles.MULTIPLE_FACES);
    expect(view.getByText(dict.errors.MULTIPLE_FACES!)).toBeTruthy();
    expect(view.queryByRole("link", { name: new RegExp(dict.create.photo.next) })).toBeNull();
  });
});

it("keeps a check outage as a plain retry, not a refusal", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["synthetic"], { type: "image/jpeg" })));
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ ok: false, code: "PHOTO_CHECK_UNAVAILABLE" }), { status: 422, headers: { "content-type": "application/json" } }));
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} /></I18nProvider>);
  await pickAndConfirm(view, en);
  await waitFor(() => expect(view.getByText(en.errors.PHOTO_CHECK_UNAVAILABLE!)).toBeTruthy());
  expect(view.container.querySelector(".refusal")).toBeNull();
  expect((view.getByRole("button", { name: new RegExp(en.create.photo.confirm) }) as HTMLButtonElement).disabled).toBe(false);
});

it("opens the adjust controls and says what to do when no face is found", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["synthetic"], { type: "image/jpeg" })));
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} /></I18nProvider>);
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["synthetic"], "sample.png", { type: "image/png" })] } });
  const img = view.container.querySelector(".cropper img")!;
  Object.defineProperties(img, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
  fireEvent.load(img);
  await waitFor(() => expect(view.container.querySelector(".cropper--missed")).toBeTruthy());
  expect((view.container.querySelector("#cropper-zoom") as HTMLElement).hidden).toBe(false);
  expect(view.getByRole("status").textContent).toBe(en.create.photo.missed);
  expect(view.getByRole("button", { name: new RegExp(en.create.photo.adjust) }).getAttribute("aria-expanded")).toBe("true");
});

it.each([320, 256])("keeps the %ipx layout crop when the entrance animation scales its painted bounds", async layoutWidth => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(layoutWidth);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() =>
    new DOMRect(0, 0, layoutWidth * 0.6, layoutWidth * 0.6));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["synthetic"], { type: "image/jpeg" })));
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto={false} rejectedCode={null} /></I18nProvider>);
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["synthetic"], "sample.png", { type: "image/png" })] } });
  const img = view.container.querySelector(".cropper img") as HTMLImageElement;
  Object.defineProperties(img, { naturalWidth: { value: 800 }, naturalHeight: { value: 1000 } });
  fireEvent.load(img);
  await waitFor(() => expect(img.style.width).toBe(`${layoutWidth}px`));
  expect(img.style.height).toBe(`${layoutWidth * 1.25}px`);
  fireEvent.click(view.getByRole("checkbox"));
  fireEvent.click(view.getByRole("button", { name: new RegExp(en.create.photo.confirm) }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const sent = vi.mocked(fetch).mock.calls[0]![1]!.body as FormData;
  const crop = JSON.parse(String(sent.get("crop")));
  expect(crop.x).toBeCloseTo(0);
  expect(crop.y).toBeCloseTo(0.02);
  expect(crop.w).toBeCloseTo(1);
  expect(crop.h).toBeCloseTo(0.8);
});
