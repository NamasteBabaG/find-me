// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { PhotoUploader } from "../PhotoUploader";
import { I18nProvider } from "@/i18n/client";
import { en } from "@/i18n/dictionaries/en";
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

it("resumes a saved paid-game photo through its supplied route, not the new-order package step", () => {
  const view = render(<I18nProvider locale="en" dict={en}><PhotoUploader childName="Example" hasPhoto rejectedCode={null} nextHref="/creating/synthetic-paid-game" /></I18nProvider>);
  expect(view.getByRole("link", { name: new RegExp(en.common.continue) }).getAttribute("href")).toBe("/creating/synthetic-paid-game");
  expect(router.prefetch).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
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
