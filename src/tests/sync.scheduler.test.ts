import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { Integration } from "../models/Integration";
import { startConfiguredSyncScheduler, SyncScheduler, SYNC_SCHEDULER_TICK_MS } from "../services/sync.scheduler";

afterEach(() => mock.restoreAll());

describe("SyncScheduler", () => {
  it("starts only when the server configuration enables scheduler startup", () => {
    let createCalls = 0;
    let startCalls = 0;
    const factory = () => {
      createCalls += 1;
      return { start: () => { startCalls += 1; } } as SyncScheduler;
    };

    assert.equal(startConfiguredSyncScheduler(false, factory), null);
    assert.equal(createCalls, 0);
    const scheduler = startConfiguredSyncScheduler(true, factory);
    assert.ok(scheduler);
    assert.equal(createCalls, 1);
    assert.equal(startCalls, 1);
  });

  it("ticks once per minute and honors the configured five-minute interval", async () => {
    assert.equal(SYNC_SCHEDULER_TICK_MS, 60_000);
    const calls: string[] = [];
    mock.method(Integration, "find", () => ({ lean: () => Promise.resolve([
      { integrationId: "not-due", status: "active", leadSource: "google_sheets", lastSyncAttemptAt: new Date(Date.now() - 4 * 60_000), syncPolicy: { policy: "newrows", pollingIntervalMinutes: 5 } },
      { integrationId: "due", status: "active", leadSource: "google_sheets", lastSyncAttemptAt: new Date(Date.now() - 5 * 60_000 - 1), syncPolicy: { policy: "newrows", pollingIntervalMinutes: 5 } },
    ]) }) as never);
    const scheduler = new SyncScheduler({ syncIntegration: async (id: string) => { calls.push(id); return {} as never; } } as never);

    await scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(calls, ["due"]);
  });

  it("polls active Google integrations and respects the concurrency limit", async () => {
    const calls: string[] = [];
    mock.method(Integration, "find", () => ({ lean: () => Promise.resolve([
      { integrationId: "one", status: "active", leadSource: "google_sheets", syncPolicy: { pollingIntervalMinutes: 5 } },
      { integrationId: "two", status: "active", leadSource: "google_sheets", syncPolicy: { pollingIntervalMinutes: 5 } },
      { integrationId: "three", status: "active", leadSource: "google_sheets", syncPolicy: { pollingIntervalMinutes: 5 } },
    ]) }) as never);
    let release: (() => void) | undefined;
    const service = { syncIntegration: async (id: string) => { calls.push(id); await new Promise<void>((resolve) => { release = resolve; }); return {} as never; } };
    const scheduler = new SyncScheduler(service as never, 2);
    const pending = scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 2);
    release?.();
    await pending;
  });
});
