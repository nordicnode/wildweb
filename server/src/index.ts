import { createApp } from "./app";
import type { ServerEnv } from "./config";
import { createJsonLogger } from "./logging";
import { runDecayTick, runScheduled } from "./scheduled";
import { createSupabaseRepository } from "./supabase-repository";

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled: async (controller: ScheduledController, env: ServerEnv, _ctx: ExecutionContext) => {
    const logger = createJsonLogger();
    const task = runScheduled(controller, logger);
    if (task === "decay" && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
      const repository = createSupabaseRepository({
        SUPABASE_URL: env.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
      });
      await runDecayTick(repository, controller.scheduledTime, logger);
    }
  },
};
