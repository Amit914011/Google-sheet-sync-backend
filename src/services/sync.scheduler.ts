import { Integration } from "../models/Integration";
import { syncService, SyncService } from "./sync.service";

export const SYNC_SCHEDULER_TICK_MS = 60_000;

export class SyncScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = 0;
  constructor(private readonly service: SyncService = syncService, private readonly maxConcurrent = 2) {}

  start(): void { if (!this.timer) this.timer = setInterval(() => { void this.tick(); }, SYNC_SCHEDULER_TICK_MS); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async tick(): Promise<void> {
    if (this.running >= this.maxConcurrent) return;
    const integrations = await Integration.find({ status: "active", leadSource: "google_sheets" }).lean();
    for (const integration of integrations) {
      if (this.running >= this.maxConcurrent) break;
      const last = integration.lastSyncAttemptAt ?? integration.lastSyncAt;
      const interval = (integration.syncPolicy?.pollingIntervalMinutes ?? 5) * 60_000;
      if (last && Date.now() - new Date(last).getTime() < interval) continue;
      this.running += 1;
      void this.service.syncIntegration(integration.integrationId).catch(() => undefined).finally(() => { this.running -= 1; });
    }
  }
}

export const startConfiguredSyncScheduler = (
  enabled: boolean,
  createScheduler: () => SyncScheduler = () => new SyncScheduler(),
): SyncScheduler | null => {
  if (!enabled) return null;
  const scheduler = createScheduler();
  scheduler.start();
  return scheduler;
};
