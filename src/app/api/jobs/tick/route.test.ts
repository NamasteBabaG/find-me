import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ tick: vi.fn(), scheduledGames: vi.fn(), heartbeat: vi.fn(), restore: vi.fn(), tail:vi.fn(), notify: vi.fn(), health: vi.fn(), retention: vi.fn(), user:vi.fn(), stuck: vi.fn(), receipts: vi.fn(), receiptEmail: "off", appEnv:'qa', storageId:'db' }));
vi.mock("@/services/payment-stuck-charge.service", () => ({ alertStuckPayPlusCharges: f.stuck }));
vi.mock("@/services/payment-receipt.service", () => ({ sweepPaymentReceipts: f.receipts }));
vi.mock('@/services/generation/retained-window-recovery', () => ({ restoreRetainedWindow: f.restore }));
vi.mock('@/services/generation/journey-source-head-recovery',()=>({resumeJourneySunburstTailHead:f.tail}));
vi.mock("@/services/container", () => ({ getContainer: () => ({ appUrl: "https://qa.example", storage:{id:f.storageId} }) }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/env", () => ({ env: () => ({ CRON_SECRET: "synthetic-cron", APP_ENV:f.appEnv, APP_URL: "https://qa.example", PAYMENT_RECEIPT_EMAIL: f.receiptEmail }) }));
vi.mock("@/lib/server/session", () => ({ currentUser: f.user }));
vi.mock("@/services/generation/queue", () => ({
  tickGeneration: f.tick, scheduledGenerationGames: f.scheduledGames,
  scheduledRecoveryGames: async () => ({ games: [], discoveryFailed: 0 }),
}));
vi.mock("@/services/jobs-heartbeat.service", () => ({ recordCronHeartbeat: f.heartbeat }));
vi.mock("@/services/admin-alert.service", () => ({ retryFailedAdminAlerts: f.notify }));
vi.mock("@/services/generation-health.service", () => ({ alertStalledGeneration: f.health }));
vi.mock("@/services/generation/capacity-alert", () => ({ alertGenerationCapacity: async () => {} }));
vi.mock("@/services/generation/kingdom-ceiling-refund", () => ({ resumeKingdomCeilingRefunds: async () => {} }));
vi.mock("@/services/generation/quality-batch", () => ({ sweepQualityBatches: async () => {} }));
vi.mock("@/services/local-patch-notifications", () => ({ deliverLocalPatchNotifications: async () => {} }));
vi.mock("@/services/retention.service", () => ({ runRetentionIfDue: f.retention }));
import { POST } from "./route";
import { POST as maintenance } from "../maintenance/route";
const request = (pathname = "/api/jobs/tick") => new Request("https://qa.example" + pathname, { method: "POST", headers: { authorization: "Bearer synthetic-cron" } });
const named = () => request("/api/jobs/tick?gameId=synthetic");
beforeEach(() => {
  f.appEnv='qa';f.storageId='db';
  f.receiptEmail = "off";
  vi.useFakeTimers(); vi.clearAllMocks();
  f.user.mockResolvedValue(null);
  vi.spyOn(console, "info").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  f.tick.mockResolvedValue({ gameId: null, status: null, pending: false });
  f.scheduledGames.mockResolvedValue([]);
  f.notify.mockResolvedValue(null); f.health.mockResolvedValue({ attempted: 0 }); f.retention.mockResolvedValue(null);
  f.stuck.mockResolvedValue({ checked: 0, alerted: 0 });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("tick diagnostics and remaining budget", () => {
  it.each(['amazon-detectives-hide-3','greatwall-detectives-hide-1','paris-detectives-hide-1'])('enrolls only a named finite tail operation without buying anything: %s',async hideId=>{
    f.tail.mockResolvedValue(true);
    const response=await POST(new Request('https://qa.example/api/jobs/tick?gameId=synthetic&mode=review-existing&restore=journey-source-head-sunburst-tail-v1&hideId='+hideId,
      {method:'POST',headers:{authorization:'Bearer synthetic-cron'}}));
    expect(await response.json()).toEqual({enrolled:true,providerCalls:0,approvalTransferred:false});
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(f.tail).toHaveBeenCalledWith(expect.anything(),'synthetic',hideId);
    expect(f.tick).not.toHaveBeenCalled();expect(f.restore).not.toHaveBeenCalled();expect(f.notify).not.toHaveBeenCalled();expect(f.retention).not.toHaveBeenCalled();
  });
  it('refuses a paid source override for a SOURCE-only finite tail before enrollment',async()=>{
    const response=await POST(new Request('https://qa.example/api/jobs/tick?gameId=synthetic&mode=review-existing&restore=journey-source-head-sunburst-tail-v1&hideId=amazon-detectives-hide-3&sourceKey=foreign:standing:render:1',
      {method:'POST',headers:{authorization:'Bearer synthetic-cron'}}));
    expect(response.status).toBe(400);expect(f.tail).not.toHaveBeenCalled();expect(f.tick).not.toHaveBeenCalled();
  });
  it('an explicit free restore yields without dispatching any generation or review', async () => {
    f.restore.mockResolvedValue(true);
    const response=await POST(new Request('https://qa.example/api/jobs/tick?gameId=synthetic&mode=review-existing&restore=retained-window-v1&hideId=synthetic-hide',
      {method:'POST',headers:{authorization:'Bearer synthetic-cron'}}));
    expect(await response.json()).toEqual({restored:true,providerCalls:0,approvalTransferred:false});
    expect(f.restore).toHaveBeenCalledWith(expect.anything(),'synthetic','synthetic-hide');
    expect(f.tick).not.toHaveBeenCalled();expect(f.notify).not.toHaveBeenCalled();expect(f.retention).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('passes a named paid source only to the free authenticated restore, never to the painter',async()=>{
    f.restore.mockResolvedValue(false);
    const response=await POST(new Request('https://qa.example/api/jobs/tick?gameId=synthetic&mode=review-existing&restore=retained-window-v1&hideId=synthetic-hide&sourceKey=synthetic-hide:standing:render:1',
      {method:'POST',headers:{authorization:'Bearer synthetic-cron'}}));
    expect((await response.json()).restored).toBe(false);
    expect(f.restore).toHaveBeenCalledWith(expect.anything(),'synthetic','synthetic-hide',undefined,undefined,'synthetic-hide:standing:render:1');
    expect(f.tick).not.toHaveBeenCalled();
  });
  it.each(['no-mode','no-hide','wrong-restore','production','wrong-storage'])('rejects invalid free restore before any work: %s',async which=>{
    if(which==='production')f.appEnv='production';if(which==='wrong-storage')f.storageId='local';
    const query='gameId=synthetic&restore='+(which==='wrong-restore'?'anything':'retained-window-v1')
      +(which==='no-mode'?'':'&mode=review-existing')+(which==='no-hide'?'':'&hideId=synthetic-hide');
    const response=await POST(new Request('https://qa.example/api/jobs/tick?'+query,{method:'POST',headers:{authorization:'Bearer synthetic-cron'}}));
    expect(response.status).toBe(400);expect(f.restore).not.toHaveBeenCalled();expect(f.tick).not.toHaveBeenCalled();
  });
  it('passes the narrower mode only for a named QA DB request and skips unrelated cron work',async()=>{
    const response=await POST(new Request('https://qa.example/api/jobs/tick?gameId=synthetic&mode=review-existing',{
      method:'POST',headers:{authorization:'Bearer synthetic-cron'},
    }));
    expect(response.status).toBe(200);
    expect(f.tick).toHaveBeenCalledWith(expect.anything(),'synthetic',30_000,270_000,{workMode:'review-existing/v1'});
    expect(f.notify).not.toHaveBeenCalled();expect(f.health).not.toHaveBeenCalled();expect(f.retention).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['owner', 'missing-owner', 'duplicate', 'production', 'with-restore', 'no-mode'])(
    'reserves the extended deadline for owner-only QA publication: %s', async mode => {
      if(mode !== 'missing-owner') f.user.mockResolvedValue({ id: 'synthetic-owner' });
      if(mode === 'production') f.appEnv = 'production';
      const query = 'gameId=synthetic&publication=sunburst-tail-v1' + (mode === 'no-mode' ? '' : '&mode=review-existing')
        + (mode === 'duplicate' ? '&publication=sunburst-tail-v1' : '')
        + (mode === 'with-restore' ? '&restore=retained-window-v1&hideId=synthetic-hide' : '');
      const response = await POST(new Request('https://qa.example/api/jobs/tick?' + query,
        { method: 'POST', headers: { authorization: 'Bearer synthetic-cron' } }));
      if(mode === 'owner') {
        expect(response.status).toBe(200);
        expect(f.tick).toHaveBeenCalledWith(expect.anything(), 'synthetic', 30_000, 540_000,
          { workMode: 'review-existing/v1', publicationOwnerId: 'synthetic-owner' });
      } else {
        expect(response.status).toBe(mode === 'missing-owner' ? 403 : 400);
        expect(f.tick).not.toHaveBeenCalled();
      }
      expect(f.notify).not.toHaveBeenCalled(); expect(f.restore).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
    });
  it.each(['no-game','production','wrong-storage','unknown-mode'])('refuses unsupported review control before dispatch: %s',async which=>{
    if(which==='production')f.appEnv='production';
    if(which==='wrong-storage')f.storageId='local';
    const query=which==='no-game'?'mode=review-existing':`gameId=synthetic&mode=${which==='unknown-mode'?'anything':'review-existing'}`;
    const response=await POST(new Request('https://qa.example/api/jobs/tick?'+query,{method:'POST',headers:{authorization:'Bearer synthetic-cron'}}));
    expect(response.status).toBe(400);expect(f.tick).not.toHaveBeenCalled();expect(f.notify).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
  });
  it("logs phase boundaries, clears its watchdog and leaks no bearer token", async () => {
    expect((await POST(named())).status).toBe(200);
    const logs = vi.mocked(console.info).mock.calls;
    expect(logs.map(row => row[1]?.phase)).toContain("generation");
    expect(logs.at(-1)?.[1]).toMatchObject({ event: "end" });
    expect(JSON.stringify(logs)).not.toContain("synthetic-cron"); expect(vi.getTimerCount()).toBe(0);
    expect(f.health).not.toHaveBeenCalled();
  });
  it("runs independent maintenance without entering a generation worker", async () => {
    expect((await maintenance(request("/api/jobs/maintenance"))).ok).toBe(true);
    expect(f.health).toHaveBeenCalledOnce();
    expect(f.stuck).toHaveBeenCalledOnce();
    expect(f.stuck.mock.calls[0]?.[1].deadlineAt - Date.now()).toBeLessThanOrEqual(25_000);
    expect(f.receipts).not.toHaveBeenCalled();
    expect(f.tick).not.toHaveBeenCalled();
  });
  it("drives receipt delivery from the authenticated maintenance clock, independently of a generation worker", async () => {
    f.receiptEmail = "on";
    expect((await maintenance(new Request("https://qa.example/api/jobs/maintenance", { method: "POST" }))).status).toBe(403);
    expect(f.receipts).not.toHaveBeenCalled();
    expect((await maintenance(request("/api/jobs/maintenance"))).ok).toBe(true);
    expect(f.receipts).toHaveBeenCalledOnce();
    expect(f.receipts.mock.calls[0]?.[1].deadlineAt - Date.now()).toBeLessThanOrEqual(20_000);
    expect(f.tick).not.toHaveBeenCalled();
  });
  it("payment-stuck/v1: a failed stuck-charge scan is logged without leaking payment details", async () => {
    f.stuck.mockRejectedValue(Error("sensitive-order-detail"));
    const response = await maintenance(request("/api/jobs/maintenance"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, failed: 1 });
    expect(console.warn).toHaveBeenCalledWith("[jobs/maintenance] task failed", { task: "payment-stuck-scan" });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("sensitive-order-detail");
    expect(f.tick).not.toHaveBeenCalled();
    expect(f.retention).toHaveBeenCalledOnce();
  });
  it("payment-stuck/v1: a tick for one world does not scan for stuck charges", async () => {
    await POST(new Request("https://qa.example/api/jobs/tick?gameId=synthetic", { method: "POST", headers: { authorization: "Bearer synthetic-cron" } }));
    expect(f.stuck).not.toHaveBeenCalled();
  });
  it("offers a separate request to every eligible world before any worker acknowledges", async () => {
    const worlds = ["world-loop", "world-fault", "world-one", "world-two", "world-three"];
    f.scheduledGames.mockResolvedValue(worlds);
    let acknowledge!: () => void;
    const barrier = new Promise<void>(resolve => { acknowledge = resolve; });
    const accepted: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const sent = new Request(input, init);
      expect(new URL(sent.url).origin).toBe("https://qa.example");
      expect(new URL(sent.url).pathname).toBe("/api/jobs/worker");
      expect(sent.method).toBe("POST");
      expect(sent.headers.get("authorization")).toBe("Bearer synthetic-cron");
      const body = await sent.json() as { gameId: string };
      accepted.push(body.gameId);
      await barrier;
      return Response.json({ accepted: true }, { status: 202 });
    }));
    const dispatch = POST(request());
    try {
      await vi.waitFor(() => expect([...accepted].sort()).toEqual([...worlds].sort()));
    } finally {
      acknowledge();
      expect((await dispatch).ok).toBe(true);
    }
    expect(f.tick).not.toHaveBeenCalled();
    expect(f.notify).not.toHaveBeenCalled();
    expect(f.retention).not.toHaveBeenCalled();
    expect(f.heartbeat).toHaveBeenCalledOnce();
  });
  it.each([true, false])("reports partial or total dispatch failure (one accepted: %s)", async accepted => {
    f.scheduledGames.mockResolvedValue(["world-fault", "world-healthy"]);
    const fetchWorker = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { gameId } = await new Request(input, init).json() as { gameId: string };
      return accepted && gameId === "world-healthy" ? Response.json({ accepted: true }, { status: 202 })
        : new Response(null, { status: 503 });
    });
    vi.stubGlobal("fetch", fetchWorker);
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ eligible: 2, accepted: Number(accepted), failed: accepted ? 1 : 2 });
    expect(fetchWorker).toHaveBeenCalledTimes(2);
    expect(f.tick).not.toHaveBeenCalled();
    expect(f.heartbeat).toHaveBeenCalledTimes(Number(accepted));
  });
  it("reports a hung phase without returning a false success or detaching work", async () => {
    let finish!: () => void;
    f.tick.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    let returned = false;
    const work = POST(named()).then(result => { returned = true; return result; });
    await vi.advanceTimersByTimeAsync(270_000);
    expect(returned).toBe(false);
    expect(console.error).toHaveBeenCalledWith("[jobs/tick]", expect.objectContaining({ event: "deadline-exceeded", phase: "generation" }));
    finish(); await work; expect(vi.getTimerCount()).toBe(0);
  });
  it("records a safe failure marker while retaining the error for the caller", async () => {
    f.tick.mockRejectedValue(Error("sensitive-provider-detail"));
    await expect(POST(named())).rejects.toThrow("sensitive-provider-detail");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("sensitive-provider-detail");
    expect(vi.getTimerCount()).toBe(0);
  });
});
