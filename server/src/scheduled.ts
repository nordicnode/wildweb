import type { Logger } from "./logging";
import type { GameRepository } from "./repository";

export const CRON_SCHEDULES = {
  energy: "*/20 * * * *",
  decay: "0 * * * *",
  koRecovery: "*/5 * * * *",
  season: "0 0 * * *",
} as const;

export type CronTask = keyof typeof CRON_SCHEDULES;

export function cronTaskFor(expression: string): CronTask | null {
  for (const [task, cron] of Object.entries(CRON_SCHEDULES)) {
    if (cron === expression) {
      return task as CronTask;
    }
  }
  return null;
}

export function runScheduled(
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  logger: Logger,
): CronTask | null {
  const task = cronTaskFor(controller.cron);
  logger.info("cron_tick", {
    task: task ?? "unknown",
    cron: controller.cron,
    scheduledTime: controller.scheduledTime,
  });
  return task;
}

/** Hourly den decay: expired posts return their creature home (the creature
 * is never deleted), den strength is recomputed, and a den at zero strength
 * becomes unowned. */
export async function runDecayTick(
  repository: Pick<GameRepository, "decayDens">,
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const result = await repository.decayDens(nowMs);
  logger.info("den_decay", {
    expiredGuards: result.expiredGuards,
    densUpdated: result.densUpdated,
    densCleared: result.densCleared,
  });
}
