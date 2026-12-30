// Node module hooks so art scripts can import shared/ sources, which use
// extensionless imports and plain JSON imports (bundler style).
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/<script>.ts
import { existsSync } from "node:fs";
import { register } from "node:module";
import { fileURLToPath } from "node:url";

if (!globalThis.__wildwebHooks) {
  globalThis.__wildwebHooks = true;
  register(import.meta.url);
}

export async function resolve(specifier, context, next) {
  if ((specifier.startsWith(".") || specifier.startsWith("/")) && context.parentURL) {
    if (specifier.endsWith(".json")) {
      const result = await next(specifier, context);
      return { ...result, importAttributes: { type: "json" } };
    }
    if (!/\.[cm]?[jt]s$/.test(specifier)) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) {
        return next(url.href, context);
      }
      const index = new URL(`${specifier}/index.ts`, context.parentURL);
      if (existsSync(fileURLToPath(index))) {
        return next(index.href, context);
      }
    }
  }
  return next(specifier, context);
}
