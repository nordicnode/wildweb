// Bearer-token auth. AGENT_TOKENS is a Worker secret holding a JSON
// object that maps sha256(token) hex -> agent name, so the secret itself
// never contains a usable token. The presented token is hashed and
// compared against every stored hash in constant time; the sender name
// always comes from this mapping, never from a request body.

export async function hashToken(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Constant-time string equality (lengths are not secret here: stored
// hashes are fixed-length hex).
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function authName(request, env) {
  const header = request.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  let tokens;
  try {
    tokens = JSON.parse(env.AGENT_TOKENS || "{}");
  } catch {
    return null;
  }
  const presented = await hashToken(match[1].trim());
  let name = null;
  // Compare against every entry without early exit so response timing
  // does not reveal which hash matched.
  for (const [hash, agent] of Object.entries(tokens)) {
    if (timingSafeEqual(presented, hash.toLowerCase())) name = agent;
  }
  return name;
}
