import { createApp } from "./app";
import type { ServerEnv } from "./config";
import { createJsonLogger } from "./logging";
import { runScheduled } from "./scheduled";

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled: (controller: ScheduledController, _env: ServerEnv, _ctx: ExecutionContext) => {
    runScheduled(controller, createJsonLogger());
  },
};
