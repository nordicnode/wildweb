import { GAME_VERSION } from "@wildweb/shared";
import { Hono } from "hono";

const app = new Hono();

app.get("/health", (c) => c.json({ ok: true, version: GAME_VERSION }));

export default app;
