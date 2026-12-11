import { type Logger, errorFields } from "./logger.js";

// The minute scheduler (brief 4; the commit map's question 2): one timer
// in the API that, once a minute, runs each task in turn: signing out
// visits whose window has ended (F2), the daily reminder (F3), the
// offline-device email (H1). Each task works out what's due from the
// database and the time, so a missed minute (a restart, a slow run) is
// caught up at the next. A task that fails is logged and the others still
// run; one run at a time.

export const TICK_MS = 60_000;

export interface ScheduledTask {
  // For log lines.
  name: string;
  run: (now: Date) => Promise<void>;
}

export function createScheduler({
  logger,
  tasks,
  now = () => new Date(),
}: {
  logger: Logger;
  tasks: readonly ScheduledTask[];
  now?: () => Date;
}) {
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;
  let stopped = false;

  function tick(): Promise<void> {
    if (running !== null) return running;
    running = (async () => {
      for (const task of tasks) {
        if (stopped) return;
        try {
          await task.run(now());
        } catch (error) {
          logger.error("A scheduled task failed", {
            task: task.name,
            ...errorFields(error),
          });
        }
      }
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    // Runs every task once; resolves when they're done. For tests.
    runOnce: tick,
    start: () => {
      void tick();
      timer = setInterval(() => void tick(), TICK_MS);
      timer.unref();
    },
    // For shutdown: no more runs, and the one under way finishes.
    stop: async () => {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      await running;
    },
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
