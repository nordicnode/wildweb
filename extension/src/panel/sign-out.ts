// Signing out, shared by the shell's sign-in steps and the Settings page.
// It lives outside panel/settings.ts so the Settings page can load on first
// open (ADR-0566) while the sign-out button stays in first paint.
import { KO_RECOVERY_ALARM, setKoWatch } from "../notify";
import { writeRoster } from "../roster";
import { clearVisitedPlaces } from "../visited-places";
import { clearWildKeys } from "../wild-keys";
import { actionButton, auth, localStore, POSTED_GUARDS_KEY, state, withBusy } from "./core";

export function signOut(): void {
  void withBusy(async () => {
    await auth.signOut();
    state.me = null;
    void writeRoster(localStore, []).catch(() => undefined);
    state.nudge = null;
    state.reveal = null;
    state.quests = null;
    state.chronicle = { status: "signed-out" };
    state.breedPick = null;
    state.loadoutEdit = null;
    state.itemEdit = null;
    state.ordersEdit = null;
    state.spar = null;
    state.clanPanel = null;
    state.step = "signed-out";
    state.view = "game";
    // Per-account notification bookkeeping goes with the session.
    await Promise.all([
      localStore.remove(POSTED_GUARDS_KEY),
      setKoWatch(localStore, []),
      localStore.remove("wildweb.myDens"),
      clearWildKeys(localStore),
      clearVisitedPlaces(localStore),
      // Lazy: village memory is background-worker code; keep it out of the
      // side panel first-paint bundle (ADR-0440 budget).
      import("../village-memory").then((m) => m.clearVillageMemory(localStore)),
      chrome.alarms.clear(KO_RECOVERY_ALARM),
    ]).catch(() => undefined);
  });
}

export function signOutButton(): HTMLButtonElement {
  return actionButton("Sign out", { action: "signout" }, signOut);
}
