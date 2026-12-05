import { v7 as uuidv7 } from 'uuid';
import type { IBankSyncRepository } from './bank-sync.repository.js';
import type { BankSyncService } from './bank-sync.service.js';

export interface BankSyncWorkerOptions {
  workerId?: string;
  pollIntervalMs?: number;
  concurrency?: number;
  leaseDurationMs?: number;
}

export interface WorkerTickStats {
  duePollsEnqueued: number;
  jobsClaimed: number;
  jobsSucceeded: number;
  jobsErroredOrRetried: number;
}

export class BankSyncPollingWorker {
  public readonly workerId: string;
  private readonly pollIntervalMs: number;
  private readonly concurrency: number;
  private readonly leaseDurationMs: number;

  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlightPromise: Promise<WorkerTickStats> | null = null;
  private nudgePending = false;

  constructor(
    private readonly repo: IBankSyncRepository,
    private readonly syncService: BankSyncService,
    options: BankSyncWorkerOptions = {},
  ) {
    this.workerId = options.workerId ?? `spendsense-sync-${uuidv7().slice(-12)}`;
    this.pollIntervalMs = options.pollIntervalMs ?? 5000;
    this.concurrency = options.concurrency ?? 3;
    this.leaseDurationMs = options.leaseDurationMs ?? 60_000;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext(100);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.nudgePending = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlightPromise) {
      try {
        await this.inFlightPromise;
      } catch {
        // Ignore shutdown transient tick failures
      }
    }
  }

  /**
   * Triggers an immediate worker wake-up when a webhook or manual sync request
   * enqueues work, without overlapping concurrent execution cycles.
   */
  nudge(): void {
    if (!this.running) return;
    this.nudgePending = true;
    if (this.inFlightPromise !== null) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.scheduleNext(1);
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.nudgePending = false;
      const p = this.tickOnce()
        .catch(() => ({
          duePollsEnqueued: 0,
          jobsClaimed: 0,
          jobsSucceeded: 0,
          jobsErroredOrRetried: 0,
        }))
        .finally(() => {
          if (this.inFlightPromise === p) {
            this.inFlightPromise = null;
          }
          if (this.running) {
            const nextDelay = this.nudgePending ? 5 : this.pollIntervalMs;
            this.scheduleNext(nextDelay);
          }
        });
      this.inFlightPromise = p;
    }, delayMs);
    this.timer.unref();
  }

  async tickOnce(): Promise<WorkerTickStats> {
    const duePollsEnqueued = await this.repo.enqueueDuePolls(this.workerId);
    const jobs = await this.repo.claimNextJobs(
      this.workerId,
      this.concurrency,
      this.leaseDurationMs,
    );

    let jobsSucceeded = 0;
    let jobsErroredOrRetried = 0;

    if (jobs.length > 0) {
      await Promise.all(
        jobs.map(async (job) => {
          try {
            await this.syncService.executeClaimedJob(job, this.workerId);
            jobsSucceeded += 1;
          } catch {
            jobsErroredOrRetried += 1;
          }
        }),
      );
    }

    return {
      duePollsEnqueued,
      jobsClaimed: jobs.length,
      jobsSucceeded,
      jobsErroredOrRetried,
    };
  }
}
