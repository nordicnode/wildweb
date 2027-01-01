import { createApp } from "./app";
import type { ServerEnv } from "./config";
import { createJsonLogger } from "./logging";
import { runScheduled, runScheduledTask } from "./scheduled";
import { createSupabaseRepository } from "./supabase-repository";
import { createSupabaseRpc, hasSupabaseConfig } from "./supabase-rpc";

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled: async (controller: ScheduledController, env: ServerEnv, _ctx: ExecutionContext) => {
    const logger = createJsonLogger();
    const task = runScheduled(controller, logger);
    if (!hasSupabaseConfig(env)) {
      return;
    }
    const repository = createSupabaseRepository(env);
    await runScheduledTask(
      task,
      {
        repository,
        rpc: createSupabaseRpc(env),
        bustle: repository,
        events: repository,
        eventSourcesOff: env.EVENT_SOURCES_OFF,
      },
      controller.scheduledTime,
      logger,
    );
  },
};
