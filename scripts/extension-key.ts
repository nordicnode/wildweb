// Creates (once) the key pair that pins the Chrome tester build's extension id (ADR-0026),
// then prints the public key and the id/origin/redirect URLs to paste into the other services.
//
// Usage: pnpm extension:key            create .keys/wildweb-chrome-testers.pem if missing, print values
//        pnpm extension:key --print    only print values from the existing .pem
//
// The private key never goes in git (.keys/ is ignored) and never ships in a zip. Back it up:
// it is the only way to keep the same extension id later.

import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHROME_KEY_ENV, extensionIdFromPublicKey, REPO_ROOT } from "./package-extension.ts";

export const KEY_PATH = path.join(REPO_ROOT, ".keys", "wildweb-chrome-testers.pem");

export function publicKeyFromPrivatePem(pem: string): string {
  const der = createPublicKey(createPrivateKey(pem)).export({ format: "der", type: "spki" });
  return Buffer.from(der).toString("base64");
}

function main(): void {
  const printOnly = process.argv.includes("--print");
  if (!existsSync(KEY_PATH)) {
    if (printOnly) {
      throw new Error(`${KEY_PATH} does not exist. Run pnpm extension:key without --print first.`);
    }
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    mkdirSync(path.dirname(KEY_PATH), { recursive: true });
    writeFileSync(KEY_PATH, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    console.log(`Created ${path.relative(REPO_ROOT, KEY_PATH)} (keep it safe; never commit it).`);
  } else {
    console.log(`Using existing ${path.relative(REPO_ROOT, KEY_PATH)}.`);
  }

  const publicKey = publicKeyFromPrivatePem(readFileSync(KEY_PATH, "utf8"));
  const id = extensionIdFromPublicKey(publicKey);
  console.log("");
  console.log("1) Add this line to .env.production at the repo root:");
  console.log(`${CHROME_KEY_ENV}=${publicKey}`);
  console.log("");
  console.log(`2) Chrome tester extension id: ${id}`);
  console.log(`   Worker EXTENSION_ORIGIN entry: chrome-extension://${id}`);
  console.log(`   Supabase redirect URL:         https://${id}.chromiumapp.org/**`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
