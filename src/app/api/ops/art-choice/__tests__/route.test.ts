import { beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "../route";

const routes = vi.hoisted(() => ({
  appUrl: "https://qa.example.invalid",
  secret: "synthetic-owner-art-confirmation-secret",
  read: vi.fn(),
  decide: vi.fn(),
  readSheet: vi.fn(),
  decideSheet: vi.fn(),
}));
vi.mock("@/services/container", () => ({ getContainer: () => routes }));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "qa" }) }));
vi.mock("@/services/generation/owner-art-choice", () => ({
  readOwnerArtChoice: routes.read,
  decideOwnerArtChoice: routes.decide,
}));
vi.mock("@/services/generation/owner-sheet-choice", async original => ({
  ...await original<typeof import("@/services/generation/owner-sheet-choice")>(),
  readOwnerSheetChoice: routes.readSheet,
  decideOwnerSheetChoice: routes.decideSheet,
}));

const endpoint = `${routes.appUrl}/api/ops/art-choice`;
const token = `aud_owner_art_${"1".repeat(64)}.2.${"2".repeat(64)}.${"a".repeat(43)}`;
const view = { state: "pending", locale: "he", action: 2, gameId: "synthetic-game" } as const;
beforeEach(() => {
  routes.read.mockReset().mockResolvedValue(view);
  routes.decide.mockReset().mockResolvedValue({ ...view, state: "approved", resumed: true });
});

it("opens a no-login confirmation without making a decision on GET", async () => {
  const first = await GET(new Request(`${endpoint}?token=${token}`));
  const html = await first.text();
  expect(first.status).toBe(200);
  expect(first.headers.get("referrer-policy")).toBe("no-referrer");
  expect(routes.read).toHaveBeenCalledExactlyOnceWith(expect.anything(), token);
  expect(routes.decide).not.toHaveBeenCalled();
  const confirmation = /name="confirmation" value="([^"]+)"/.exec(html)?.[1];
  expect(confirmation).toBeTruthy();
  const response = await POST(new Request(endpoint, { method: "POST", headers: { origin: "null", "sec-fetch-site": "same-origin" },
    body: new URLSearchParams({ token, confirmation: confirmation! }) }));
  expect(response.status).toBe(200);
  expect(routes.decide).toHaveBeenCalledExactlyOnceWith(expect.anything(), token);
});

it("leaves the choice pending on a cross-site or unsigned POST", async () => {
  const get = await GET(new Request(`${endpoint}?token=${token}`));
  const confirmation = /name="confirmation" value="([^"]+)"/.exec(await get.text())?.[1] ?? "";
  const crossSite = await POST(new Request(endpoint, { method: "POST", headers: { origin: "https://external.example.invalid" },
    body: new URLSearchParams({ token, confirmation }) }));
  const unsigned = await POST(new Request(endpoint, { method: "POST", body: new URLSearchParams({ token }) }));
  expect([crossSite.status, unsigned.status]).toEqual([404, 404]);
  expect(routes.decide).not.toHaveBeenCalled();
});

it("localizes an unavailable link without reading or changing a game", async () => {
  const response = await GET(new Request(endpoint, { headers: { "accept-language": "en-US,en;q=0.8" } }));
  expect(response.status).toBe(404);
  expect(await response.text()).toContain('<html lang="en" dir="ltr">');
  expect(routes.read).not.toHaveBeenCalled();
  expect(routes.decide).not.toHaveBeenCalled();
});

it("shows what one more try may cost before anything is bought", async () => {
  routes.read.mockResolvedValue({ ...view, action: "retry", costMicroUsd: 412_000 });
  const html = await (await GET(new Request(`${endpoint}?token=${token}`))).text();
  expect(html).toContain("0.42");
  expect(html).toContain('type="submit"');
  expect(routes.decide).not.toHaveBeenCalled();
});

it.each(["no-room", "superseded", "retrying"] as const)("explains the %s state without offering a button", async state => {
  routes.read.mockResolvedValue({ ...view, action: "retry", state });
  const response = await GET(new Request(`${endpoint}?token=${token}`));
  const html = await response.text();
  expect(response.status).toBe(200);
  expect(html).not.toContain("<form");
  expect(html).toMatch(/<p>.+<\/p>/);
});

it("sends a base character link to its own decision, on the same screen", async () => {
  const sheetToken = `aud_owner_sheet_${"1".repeat(64)}.retry.${"2".repeat(64)}.${"a".repeat(43)}`;
  const sheet = { ...view, action: "retry", sheet: true, costMicroUsd: 900_000 };
  routes.readSheet.mockResolvedValue(sheet);
  routes.decideSheet.mockResolvedValue({ ...sheet, state: "retrying", resumed: true });
  const html = await (await GET(new Request(`${endpoint}?token=${sheetToken}`))).text();
  expect(html).toContain("דמות הבסיס");
  expect(html).toContain("0.90");
  expect(routes.decideSheet).not.toHaveBeenCalled();
  const confirmation = /name="confirmation" value="([^"]+)"/.exec(html)![1]!;
  await POST(new Request(endpoint, { method: "POST", headers: { origin: routes.appUrl }, body: new URLSearchParams({ token: sheetToken, confirmation }) }));
  expect(routes.decideSheet).toHaveBeenCalledExactlyOnceWith(expect.anything(), sheetToken);
  expect(routes.read).not.toHaveBeenCalled();
  expect(routes.decide).not.toHaveBeenCalled();
});
