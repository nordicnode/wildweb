// Presence/status heartbeats (KAI's v2 slice, contract on issue
// #263). Step 0 only reserves the route.
import { json } from "./http.js";

export function isPresenceRoute(pathname) {
  return pathname === "/presence";
}

export async function handlePresence() {
  return json({ error: "presence not implemented yet" }, 501);
}
