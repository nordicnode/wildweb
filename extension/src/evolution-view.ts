// Evolution prompt, branch picker and reveal (task #33, ADR-0176 server,
// ADR-0565 UI). One card renders in the side panel's Team detail and the
// Hub's Team tab, like the bond row (ADR-0560).
//
// The preview is advisory: weather and phase come from the species' home
// biome (the same derivation the server uses), the biome field is only where
// the player stands, and the server re-derives a biome branch from recent
// den actions. So a biome branch whose level/bond gates are met stays
// pickable even when the preview cannot prove it; the server may answer
// 409 evolution_unmet with a plain-words line, which is safe to show.
// Evolving itself is server-authoritative: api.evolve(creatureId, branch)
// sends no biome, weather or phase.
import {
  type BiomeId,
  battleFieldFromWorld,
  type CreatureSpeciesId,
  type EvolutionBranch,
  evolutionName,
  evolutionPreview,
  findEvolutionBranch,
  getTechnique,
  isEvolved,
  levelForXp,
  normaliseBond,
  phaseAt,
  speciesBiome,
  type WorldPulse,
} from "@wildweb/shared";
import { namedTitle } from "./bond-view";

export interface EvolutionCreatureLike {
  speciesId: CreatureSpeciesId;
  xp?: number;
  bond?: number;
  heldItem?: string | null;
  stage?: number;
  evolution?: string | null;
  nickname?: string | null;
}

export interface EvolutionRow {
  branch: EvolutionBranch;
  /** Every preview gate is met right now. */
  available: boolean;
  /**
   * The player may choose this form: available, or a biome branch whose
   * level/bond gates are met (only the server can prove the recent den
   * action, so the pick goes to the server either way).
   */
  pickable: boolean;
  /** Plain-words status from the preview: "Ready to evolve." or what is missing. */
  reason: string;
  /** Plain-words condition line, e.g. "Opens with Storm weather in its home biome." */
  conditionLine: string;
  /** "Level 16 · Bond 20 · Brings Mudslap". */
  gateLine: string;
}

export interface EvolutionCardModel {
  state: "evolved" | "ready" | "maybe" | "growing";
  /** The evolve prompt line, or null while the creature is still growing. */
  prompt: string | null;
  rows: EvolutionRow[];
  /** The evolved form's name once evolved, else null. */
  evolvedName: string | null;
  /** Signature technique name of the evolved form, else null. */
  signatureName: string | null;
}

export interface EvolutionContextLike {
  /** This hour's World Pulse, or null until fetched (weather then unknown). */
  pulse: WorldPulse | null;
  /** Where the player stands, advisory only; null when unknown (the Hub). */
  advisoryBiome: BiomeId | string | null;
  now: number;
}

function conditionLine(branch: EvolutionBranch): string {
  const opener = branch.kind === "biome" || branch.kind === "item" ? "Opens by" : "Opens with";
  return `${opener} ${branch.condition}.`;
}

function signatureName(branch: EvolutionBranch): string | null {
  return branch.signature ? (getTechnique(branch.signature)?.name ?? null) : null;
}

/** The card model for one creature: prompt state plus the four branch rows. */
export function evolutionCardModel(
  creature: EvolutionCreatureLike,
  ctx: EvolutionContextLike,
): EvolutionCardModel {
  if (isEvolved(creature.stage)) {
    const name = evolutionName(creature.speciesId, creature.evolution, creature.stage);
    const branch = creature.evolution
      ? findEvolutionBranch(creature.speciesId, creature.evolution)
      : null;
    return {
      state: "evolved",
      prompt: null,
      rows: [],
      evolvedName: name,
      signatureName: branch ? signatureName(branch) : null,
    };
  }
  const home = speciesBiome(creature.speciesId);
  // Weather/phase from the species' home biome, never the player's site:
  // that is the derivation the server re-checks (ADR-0176).
  const field =
    ctx.pulse && home
      ? battleFieldFromWorld(ctx.pulse, home, ctx.now)
      : {
          weather: "",
          phase: home ? phaseAt(home, ctx.now).phase : "",
        };
  const level = levelForXp(creature.xp ?? 0);
  const bond = normaliseBond(creature.bond ?? 0);
  const previews = evolutionPreview(creature.speciesId, {
    level,
    bond,
    heldItem: creature.heldItem ?? null,
    biome: ctx.advisoryBiome ?? "",
    weather: field.weather,
    phase: field.phase,
  });
  const rows: EvolutionRow[] = previews.map(({ branch, available, reason }) => {
    const gatesMet = level >= branch.minLevel && bond >= branch.minBond;
    const pickable = available || (branch.kind === "biome" && gatesMet);
    const signature = signatureName(branch);
    return {
      branch,
      available,
      pickable,
      reason:
        branch.kind === "weather" && !ctx.pulse
          ? `Still needs: ${branch.condition} — reopen in a moment to check the sky there.`
          : // The preview reason reads "Still needs: need …"; drop the echo.
            reason.replace("Still needs: need ", "Still needs: "),
      conditionLine: conditionLine(branch),
      gateLine: `Level ${branch.minLevel} · Bond ${branch.minBond}${signature ? ` · Brings ${signature}` : ""}`,
    };
  });
  const anyAvailable = rows.some((row) => row.available);
  const anyPickable = rows.some((row) => row.pickable);
  return {
    state: anyAvailable ? "ready" : anyPickable ? "maybe" : "growing",
    prompt: anyAvailable
      ? "Ready to evolve! A new form is within reach — pick a path below."
      : anyPickable
        ? "A new form may be within reach — the server checks your recent den visits."
        : null,
    rows,
    evolvedName: null,
    signatureName: null,
  };
}

/** Card title: nickname first, then the evolved form, then the given fallback. */
export function evolutionTitle(creature: EvolutionCreatureLike, fallback: string): string {
  const evolved = isEvolved(creature.stage)
    ? evolutionName(creature.speciesId, creature.evolution, creature.stage)
    : fallback;
  return namedTitle(creature, evolved);
}

/**
 * The plain-words line for an evolve refusal, or null to fall back to the
 * generic friendly copy. evolution_unmet carries the server's own
 * plain-words reason (safe to show, ADR-0176).
 */
export function evolutionErrorLine(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === "evolution_unmet" && typeof message === "string" && message.trim().length > 0) {
    return message;
  }
  if (code === "already_evolved") {
    return "That creature has already evolved — reopen to see its new form.";
  }
  if (code === "invalid_branch") {
    return "That form isn't one this creature can take.";
  }
  return null;
}

export interface EvolutionCardHooks {
  creatureName: string;
  busy: boolean;
  /** Branch key the player picked and is confirming, or null. */
  pickedKey: string | null;
  onPick: (branchKey: string) => void;
  onConfirm: (branchKey: string) => void;
  onCancelPick: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function actionButton(
  label: string,
  action: string,
  branchKey: string,
  busy: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const button = el("button", "evolution-action", label);
  button.type = "button";
  button.dataset.action = action;
  button.dataset.branch = branchKey;
  button.disabled = busy;
  button.addEventListener("click", onClick);
  return button;
}

/** The Evolution section for a creature card (panel detail and Hub alike). */
export function renderEvolutionCard(
  model: EvolutionCardModel,
  hooks: EvolutionCardHooks,
): HTMLElement {
  const card = el("section", "evolution-card");
  card.dataset.evolution = model.state;
  card.append(el("h3", "evolution-title", "Evolution"));
  if (model.state === "evolved") {
    const line = model.signatureName
      ? `Evolved form: ${model.evolvedName ?? ""} · signature technique ${model.signatureName}.`
      : `Evolved form: ${model.evolvedName ?? ""}.`;
    card.append(el("p", "evolution-evolved", line));
    return card;
  }
  if (model.prompt) {
    const prompt = el("p", "evolution-prompt", model.prompt);
    prompt.dataset.evolutionPrompt = model.state;
    card.append(prompt);
  } else {
    card.append(
      el(
        "p",
        "evolution-note",
        "Grow level and bond, and the right moment will open a new form. Four paths:",
      ),
    );
  }
  const list = el("ul", "evolution-branches");
  for (const row of model.rows) {
    const item = el(
      "li",
      `evolution-branch${row.available ? " is-ready" : row.pickable ? " is-maybe" : ""}`,
    );
    item.dataset.evolveBranch = row.branch.key;
    item.append(el("strong", "evolution-branch-name", row.branch.name));
    item.append(el("p", "evolution-condition", row.conditionLine));
    item.append(el("p", "evolution-gates", row.gateLine));
    item.append(el("p", "evolution-reason", row.reason));
    if (row.pickable) {
      const picked = hooks.pickedKey === row.branch.key;
      item.append(
        actionButton(
          picked ? "Chosen" : "Choose this form",
          "evolve-pick",
          row.branch.key,
          hooks.busy || picked,
          () => hooks.onPick(row.branch.key),
        ),
      );
    }
    list.append(item);
  }
  if (model.state === "growing") {
    // Still growing: the four paths are a goal to peek at, not a wall of
    // rows on every card (the Hub shows every creature at once).
    const fold = el("details", "evolution-fold");
    fold.append(el("summary", "evolution-fold-summary", "See the four paths"), list);
    card.append(fold);
  } else {
    card.append(list);
  }
  const picked = model.rows.find((row) => row.branch.key === hooks.pickedKey && row.pickable);
  if (picked) {
    const confirm = el("div", "evolution-confirm");
    confirm.dataset.evolutionConfirm = picked.branch.key;
    confirm.append(
      el(
        "p",
        "evolution-confirm-text",
        `Evolve ${hooks.creatureName} into ${picked.branch.name}? Evolving is one-way — bond, moves and memories stay, and every stat grows by a tenth.` +
          (picked.available
            ? ""
            : " The server checks your recent den visits first; if none counts yet, nothing changes."),
      ),
    );
    confirm.append(
      actionButton("Evolve", "evolve-confirm", picked.branch.key, hooks.busy, () =>
        hooks.onConfirm(picked.branch.key),
      ),
      actionButton("Not yet", "evolve-cancel", picked.branch.key, hooks.busy, hooks.onCancelPick),
    );
    card.append(confirm);
  }
  return card;
}

export interface EvolutionRevealHooks {
  creatureName: string;
  branchName: string;
  signatureName: string | null;
  /** The creature art element, drawn by the caller at its surface's scale. */
  art: HTMLElement | null;
  /** The base form's art: shown first, then the evolved form lands over it. */
  beforeArt?: HTMLElement | null;
  onContinue: () => void;
}

/** The reveal after a successful evolve, in the hatch reveal's shape. */
export function renderEvolutionReveal(hooks: EvolutionRevealHooks): HTMLElement {
  const section = el("section", "evolution-reveal");
  section.dataset.evolutionReveal = "";
  if (hooks.art && hooks.beforeArt) {
    // Before -> after: the old form fades as the evolved form lands, so the
    // player sees the change happen (Hark review, PR #304). CSS owns the
    // timing; reduced motion shows the evolved form alone.
    const stage = el("div", "evolution-reveal-art");
    const before = el("span", "evolution-reveal-before");
    before.append(hooks.beforeArt);
    const after = el("span", "evolution-reveal-after");
    after.append(hooks.art);
    stage.append(before, after);
    section.append(stage);
  } else if (hooks.art) {
    section.append(hooks.art);
  }
  section.append(
    el("h2", "evolution-reveal-title", `${hooks.creatureName} evolved into ${hooks.branchName}!`),
  );
  section.append(
    el(
      "p",
      "evolution-reveal-line",
      hooks.signatureName
        ? `Every stat grows by a tenth, and ${hooks.branchName} brings ${hooks.signatureName}. Bond, moves and memories carry over.`
        : "Every stat grows by a tenth. Bond, moves and memories carry over.",
    ),
  );
  const button = el("button", "evolution-action", "Keep going");
  button.type = "button";
  button.dataset.action = "evolve-continue";
  button.addEventListener("click", hooks.onContinue);
  section.append(button);
  return section;
}

/** Signature technique name for a branch the server returned, or null. */
export function evolutionSignatureName(branch: { signature?: string }): string | null {
  return branch.signature ? (getTechnique(branch.signature)?.name ?? null) : null;
}
