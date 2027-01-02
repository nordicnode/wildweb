import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Vitest globalSetup: build extension/dist once before any suite runs.
// build-safety, hub-lazy-tabs and panel-lazy-tabs all read dist/; each used
// to run `pnpm build` in its own beforeAll, and in parallel workers vite's
// project-wide lock failed one of them ("Found another Vite build process").
export default function setup(): void {
  const extensionRoot = fileURLToPath(new URL("..", import.meta.url));
  execSync("pnpm build", { cwd: extensionRoot, stdio: "pipe" });
}
