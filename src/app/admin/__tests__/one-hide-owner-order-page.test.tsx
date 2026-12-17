import React, { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterAll, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/dictionaries/en";
import { ONE_HIDE_HOLD } from "@/services/generation/one-hide-owner-record";
import { ONE_HIDE_AWAITING_OWNER } from "@/services/generation/one-hide-owner-hold";
import AdminOrderPage from "../orders/[gameId]/page";
import { OneHideOwnerRecoveryForm } from "../orders/[gameId]/OneHideOwnerRecoveryForm";

vi.stubGlobal("React", React);
afterAll(() => vi.unstubAllGlobals());

const fixture = vi.hoisted(() => ({ order: vi.fn(), options: vi.fn(), admin: "synthetic-operator" }));
vi.mock("@/lib/server/require-admin", () => ({ requireAdmin: async () => ({ id: fixture.admin }) }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: en }) }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ payment: {} }) }));
vi.mock("@/services/admin.service", () => ({ orderDetailForAdmin: fixture.order }));
vi.mock("@/services/generation/one-hide-owner-recovery", async importOriginal => ({
  ...await importOriginal<typeof import("@/services/generation/one-hide-owner-recovery")>(), oneHideOwnerOptions: fixture.options,
}));

type Element = ReactElement<{ children?: ReactNode; operatorId?: string }>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Element["props"]>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function orderInput(currentStep: string) {
  const gameId = "synthetic-r4-order";
  fixture.order.mockResolvedValue({ game: { id: gameId, styleVersion: "local-patch-world-v1", scenes: [], orders: [],
    jobs: [{ currentStep, status: "FAILED", attempts: 3, lastError: "Synthetic stop reason" }] },
  status: "TARGETS_GENERATING", costCents: 0, activity: [], failedSpots: [], paintedSpots: [] });
  return { params: Promise.resolve({ gameId }), searchParams: Promise.resolve({}) };
}

describe("the order page's owner recovery hold", () => {
  it.each([ONE_HIDE_HOLD, ONE_HIDE_AWAITING_OWNER])("keeps the stop notice when the owner has no eligible R4 options for %s", async currentStep => {
    fixture.options.mockResolvedValueOnce(null);
    const input = orderInput(currentStep);
    const children = elements(await AdminOrderPage(input));
    const form = children.find(element => element.type === OneHideOwnerRecoveryForm);
    expect(form?.props.operatorId).toBe(fixture.admin);
    await expect(OneHideOwnerRecoveryForm({ gameId: (await input.params).gameId, operatorId: form!.props.operatorId! })).resolves.toBeNull();
    expect.soft(children.some(element => element.type === "p" && Array.isArray(element.props.children)
      && element.props.children.includes("Synthetic stop reason"))).toBe(true);
  });

  it("passes the signed-in administrator through the form's existing operator check", async () => {
    fixture.admin = "synthetic-other-admin";
    fixture.options.mockResolvedValue(null);
    const input = orderInput(ONE_HIDE_AWAITING_OWNER);
    const form = elements(await AdminOrderPage(input)).find(element => element.type === OneHideOwnerRecoveryForm);
    expect(form?.props.operatorId).toBe(fixture.admin);
    await expect(OneHideOwnerRecoveryForm({ gameId: (await input.params).gameId, operatorId: form!.props.operatorId! })).resolves.toBeNull();
    expect(fixture.options).toHaveBeenCalledWith(expect.anything(), (await input.params).gameId, fixture.admin);
  });
});
