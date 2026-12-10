import {
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { ReleaseExpiredReservationsHandler } from '../../application/time-tracking/budget.handlers';

/** Periodically returns budget holds whose approval never completed. */
export class ReservationCleanupJob
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ReservationCleanupJob.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    private readonly handler: ReleaseExpiredReservationsHandler,
    private readonly intervalMs: number,
  ) {}
  setProjectReconciler(
    reconcile: Parameters<
      ReleaseExpiredReservationsHandler['setProjectReconciler']
    >[0],
  ): void {
    this.handler.setProjectReconciler(reconcile);
  }
  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.runOnce(), this.intervalMs);
    this.timer.unref();
  }
  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }
  /** One pass; overlapping passes are skipped. Returns the number released. */
  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const released = await this.handler.execute();
      if (released > 0)
        this.logger.log(`Released ${released} expired budget reservation(s)`);
      return released;
    } catch (error) {
      this.logger.error(
        `Budget reservation cleanup failed: ${(error as Error).message}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }
}
