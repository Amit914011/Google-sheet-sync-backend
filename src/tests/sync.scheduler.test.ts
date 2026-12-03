import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { Integration } from "../models/Integration";
import { SyncScheduler } from "../services/sync.scheduler";

afterEach(() => mock.restoreAll());

describe("SyncScheduler", () => {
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
