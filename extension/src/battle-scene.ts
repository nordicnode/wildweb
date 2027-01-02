import type { BattleSide, StatusId } from "@wildweb/shared";
import { isValidBattleLog } from "./battle-replay";

// Animated den battle replay (ADR-0069): the pure half. A stored battle log
// (v1 round hits, ADR-0031, or v2 events, design 12.3) becomes a list of
// "beats" (one visible moment each: a hit, a miss, a status, a KO...) and then
// a list of animation frames. Every frame is a plain description (offsets,
// flash, fade, HP shown, status icon, pop-up numbers), derived only from the
// log, so the replay is deterministic and unit-tested without a canvas. The
// canvas half lives in hub/battle-replay-view.ts. No gameplay is decided here.

export interface SceneFighter {
  speciesId: string;
  side: BattleSide;
  maxHp: number;
  /** Evolution (ADR-0176), when the log carries it: stage 1 draws evolved. */
  stage?: number;
  evolution?: string | null;
}

export type SceneBeat =
  | {
      kind: "hit";
      turn: number;
      actor: number;
      target: number;
      damage: number;
      hpAfter: number;
      crit: boolean;
    }
  | { kind: "miss"; turn: number; actor: number; target: number; text: "MISS" | "BLOCK" }
  | { kind: "chip"; turn: number; actor: number; damage: number; hpAfter: number }
  | { kind: "heal"; turn: number; actor: number; amount: number; hpAfter: number }
  | { kind: "status"; turn: number; actor: number; status: StatusId; on: boolean }
  | { kind: "stage"; turn: number; actor: number; up: boolean; stat: string }
  | { kind: "field"; turn: number; text: string }
  | { kind: "ko"; turn: number; actor: number };

export interface Scene {
  version: 1 | 2;
  winner: BattleSide;
  turns: number;
  fighters: SceneFighter[];
  beats: SceneBeat[];
}

export type PopupTone = "dmg" | "crit" | "heal" | "miss" | "up" | "down";

export interface FighterFrame {
  /** Screen x offset in canvas pixels (lunges point at the other side). */
  dx: number;
  /** Screen y offset (negative is up: the winner's bounce). */
  dy: number;
  flash: "none" | "white" | "heal";
  /** 1 fully drawn, 0 gone (KO fade, drawn with an ordered dither). */
  visible: number;
  hp: number;
  /** The newest status still on the creature, shown over its head. */
  status: StatusId | null;
  /** Pixels the status icon still has to drop in (0 when settled). */
  statusDrop: number;
}

export interface FramePopup {
  fighter: number;
  text: string;
  tone: PopupTone;
  /** Pixels risen since the pop (0 on its first frame). */
  rise: number;
}

export interface SceneFrame {
  /** Index into `scene.beats`; -1 for the line-up, `beats.length` for the winner's bounce. */
  beat: number;
  fighters: FighterFrame[];
  popups: FramePopup[];
  caption: string;
}

/** One animation tick. */
export const SCENE_TICK_MS = 90;

// --- Normalising v1 and v2 logs ----------------------------------------------

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function fightersOf(list: unknown): SceneFighter[] | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const out: SceneFighter[] = [];
  for (const f of list) {
    if (
      !isRec(f) ||
      typeof f.speciesId !== "string" ||
      (f.side !== "attacker" && f.side !== "defender") ||
      !num(f.maxHp) ||
      f.maxHp <= 0
    )
      return null;
    out.push({
      speciesId: f.speciesId,
      side: f.side,
      maxHp: f.maxHp,
      // Cosmetic only: a malformed stage/branch is dropped, never a reason
      // to hide the whole battle.
      ...(num(f.stage) ? { stage: f.stage } : {}),
      ...(typeof f.evolution === "string" ? { evolution: f.evolution } : {}),
    });
  }
  return out;
}

const HIT_CRIT = 2; // HIT_FLAGS.crit in shared/src/battle/v2/rules.ts

/**
 * Beats from v2 events. A malformed hit or KO rejects the log (the card then
 * shows its error line); a malformed event of any other kind is skipped, so a
 * shape change in a cosmetic event never hides the whole battle.
 */
function v2Beats(events: unknown[], fighters: SceneFighter[]): SceneBeat[] | null {
  const n = fighters.length;
  const who = (i: unknown): i is number => num(i) && Number.isInteger(i) && i >= 0 && i < n;
  const beats: SceneBeat[] = [];
  // Tracked so a 0-turn status can be told apart (Focused landing vs being
  // used up: the engine logs turns=0 for both) and so HP paid by
  // overexertion, which only the sta event records, still shows.
  const hp = fighters.map((f) => f.maxHp);
  const active = fighters.map(() => new Set<string>());
  for (const e of events) {
    if (!Array.isArray(e) || !num(e[0]) || typeof e[1] !== "string") return null;
    const turn = e[0];
    const [, kind, a, b, c, d, f, g] = e as unknown[];
    switch (kind) {
      case "hit":
        if (!who(a) || !who(b) || !num(d) || !num(f)) return null;
        beats.push({
          kind: "hit",
          turn,
          actor: a,
          target: b,
          damage: d,
          hpAfter: Math.max(0, f),
          crit: num(g) && (g & HIT_CRIT) !== 0,
        });
        hp[b] = Math.max(0, f);
        break;
      case "miss":
      case "block":
        if (!who(a) || !who(b)) break;
        beats.push({
          kind: "miss",
          turn,
          actor: a,
          target: b,
          text: kind === "miss" ? "MISS" : "BLOCK",
        });
        break;
      case "tick":
        if (!who(a) || !num(c) || !num(d)) break;
        if (c < 0)
          beats.push({ kind: "chip", turn, actor: a, damage: -c, hpAfter: Math.max(0, d) });
        else if (c > 0) beats.push({ kind: "heal", turn, actor: a, amount: c, hpAfter: d });
        hp[a] = Math.max(0, d);
        break;
      case "recoil":
        if (!who(a) || !num(b) || !num(c)) break;
        if (b > 0) beats.push({ kind: "chip", turn, actor: a, damage: b, hpAfter: Math.max(0, c) });
        hp[a] = Math.max(0, c);
        break;
      case "hazard-hit":
      case "passive-hit":
        if (!who(a) || !num(c) || !num(d)) break;
        if (c > 0) beats.push({ kind: "chip", turn, actor: a, damage: c, hpAfter: Math.max(0, d) });
        hp[a] = Math.max(0, d);
        break;
      case "heal":
        if (!who(a) || !num(b) || !num(c)) break;
        if (b > 0) beats.push({ kind: "heal", turn, actor: a, amount: b, hpAfter: c });
        hp[a] = Math.max(0, c);
        break;
      case "status": {
        if (!who(a) || typeof b !== "string" || !num(c)) break;
        // Timed statuses land with turns > 0 and leave with 0; an untilUsed
        // status (Focused) lands with 0 too, so a 0 for a status that is not
        // on the creature is it landing, and a 0 for one that is, it leaving.
        const on = c > 0 || !(active[a]?.has(b) ?? false);
        if (on) active[a]?.add(b);
        else active[a]?.delete(b);
        beats.push({ kind: "status", turn, actor: a, status: b as StatusId, on });
        if (num(d)) hp[a] = Math.max(0, d);
        break;
      }
      case "sta": {
        // [turn, "sta", actor, staAfter, hpAfter]. Ordinary stamina spend and
        // regen keep hpAfter; overexertion pays HP first, and this event is
        // the only record of that loss.
        if (!who(a) || !num(c)) break;
        const hpAfter = Math.max(0, c);
        const before = hp[a] ?? hpAfter;
        if (hpAfter < before)
          beats.push({ kind: "chip", turn, actor: a, damage: before - hpAfter, hpAfter });
        hp[a] = hpAfter;
        break;
      }
      case "stage":
        if (!who(a) || typeof b !== "string" || !num(c)) break;
        if (c !== 0) beats.push({ kind: "stage", turn, actor: a, up: c > 0, stat: b });
        break;
      case "weather":
        if (typeof a !== "string") break;
        if (a !== "clear" && turn > 0)
          beats.push({ kind: "field", turn, text: `${words(a)} sets in.` });
        break;
      case "terrain":
        if (typeof a !== "string") break;
        if (a !== "none" && turn > 0)
          beats.push({ kind: "field", turn, text: `${words(a)} spreads.` });
        break;
      case "ko":
        if (!who(a)) return null;
        beats.push({ kind: "ko", turn, actor: a });
        break;
      default:
        // round, tech, rest, buff, veil, hazard, taunt, brace, cover,
        // reset, trait/quirk/item, enter, end and kinds added later: not drawn.
        break;
    }
  }
  return beats;
}

/**
 * A scene from either log version, or null when the body is not a battle log
 * this build can replay (the card then keeps its error state).
 */
export function sceneFromLog(log: unknown): Scene | null {
  if (!isRec(log)) return null;
  if (log.v === 2 && Array.isArray(log.events)) {
    const fighters = fightersOf(log.combatants);
    if (!fighters || (log.winner !== "attacker" && log.winner !== "defender")) return null;
    const beats = v2Beats(log.events, fighters);
    if (!beats) return null;
    return {
      version: 2,
      winner: log.winner,
      turns: num(log.turns) ? log.turns : 0,
      fighters,
      beats: withKos(beats, fighters),
    };
  }
  if (!isValidBattleLog(log)) return null;
  const fighters: SceneFighter[] = log.fighters.map((f) => {
    const raw = f as unknown as Rec;
    return {
      speciesId: f.speciesId,
      side: f.side,
      maxHp: f.maxHp,
      ...(num(raw.stage) ? { stage: raw.stage } : {}),
      ...(typeof raw.evolution === "string" ? { evolution: raw.evolution } : {}),
    };
  });
  const beats: SceneBeat[] = log.hits.map(([turn, actor, target, damage, hpAfter]) => ({
    kind: "hit",
    turn,
    actor,
    target,
    damage,
    hpAfter: Math.max(0, hpAfter),
    crit: false,
  }));
  return {
    version: 1,
    winner: log.winner,
    turns: log.rounds,
    fighters,
    beats: withKos(beats, fighters),
  };
}

/** Adds a KO beat after the blow that empties a creature, unless the log already has one. */
function withKos(beats: SceneBeat[], fighters: SceneFighter[]): SceneBeat[] {
  const hp = fighters.map((f) => f.maxHp);
  const down = fighters.map(() => false);
  const out: SceneBeat[] = [];
  for (const beat of beats) {
    if (beat.kind === "ko") {
      if (!down[beat.actor]) {
        down[beat.actor] = true;
        out.push(beat);
      }
      continue;
    }
    out.push(beat);
    const who = beat.kind === "hit" ? beat.target : "actor" in beat ? beat.actor : -1;
    if (beat.kind === "hit" || beat.kind === "chip" || beat.kind === "heal") {
      hp[who] = beat.hpAfter;
      if (beat.hpAfter <= 0 && !down[who]) {
        down[who] = true;
        out.push({ kind: "ko", turn: beat.turn, actor: who });
      }
    }
  }
  return out;
}

function words(id: string): string {
  const s = id.replaceAll("-", " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// --- Labels and text ---------------------------------------------------------

/** "Bognewt", or "Bognewt 2" when a side fields the same species twice; foes say "foe". */
export function sceneLabels(scene: Scene): string[] {
  const totals = new Map<string, number>();
  for (const f of scene.fighters)
    totals.set(`${f.side}:${f.speciesId}`, (totals.get(`${f.side}:${f.speciesId}`) ?? 0) + 1);
  const seen = new Map<string, number>();
  return scene.fighters.map((f) => {
    const key = `${f.side}:${f.speciesId}`;
    const k = (seen.get(key) ?? 0) + 1;
    seen.set(key, k);
    const name = words(f.speciesId);
    const side = f.side === "attacker" ? "Attacker" : "Defender";
    return (totals.get(key) ?? 0) > 1
      ? `${side} ${name.toLowerCase()} ${k}`
      : `${side} ${name.toLowerCase()}`;
  });
}

export function beatText(beat: SceneBeat, labels: string[]): string {
  const l = (i: number) => labels[i] ?? "Unknown";
  switch (beat.kind) {
    case "hit":
      return `${l(beat.actor)} hits ${l(beat.target)} for ${beat.damage}${beat.crit ? ", a critical blow" : ""}.`;
    case "miss":
      return beat.text === "MISS"
        ? `${l(beat.actor)} misses ${l(beat.target)}.`
        : `${l(beat.target)} blocks ${l(beat.actor)}.`;
    case "chip":
      return `${l(beat.actor)} takes ${beat.damage} damage.`;
    case "heal":
      return `${l(beat.actor)} recovers ${beat.amount} HP.`;
    case "status":
      return beat.on
        ? `${l(beat.actor)} is ${words(beat.status).toLowerCase()}.`
        : `${l(beat.actor)} shakes off ${words(beat.status).toLowerCase()}.`;
    case "stage":
      return `${l(beat.actor)}'s ${beat.stat} ${beat.up ? "rises" : "falls"}.`;
    case "field":
      return beat.text;
    case "ko":
      return `${l(beat.actor)} is knocked out.`;
  }
}

/** The reduced-motion and screen-reader log: line-up, each beat with its turn, outcome. */
export function sceneTextLines(scene: Scene): string[] {
  const labels = sceneLabels(scene);
  const side = (s: BattleSide) =>
    labels.filter((_, i) => scene.fighters[i]?.side === s).join(", ") || "none";
  const lines = [`Attackers: ${side("attacker")} vs Defenders: ${side("defender")}.`];
  const word = scene.version === 2 ? "Turn" : "Round";
  for (const beat of scene.beats) lines.push(`${word} ${beat.turn}: ${beatText(beat, labels)}`);
  const outcome = scene.winner === "attacker" ? "Attackers win" : "Defenders hold";
  const unit = scene.version === 2 ? "turn" : "round";
  lines.push(`${outcome} in ${scene.turns} ${scene.turns === 1 ? unit : `${unit}s`}.`);
  return lines;
}

// --- Frames ------------------------------------------------------------------

const LUNGE = [1, 3, 2, 0];
const RISE = [0, 2, 4, 5, 6];
const FADE = [0.75, 0.5, 0.25, 0];
const BOUNCE = [0, -2, -3, -2, 0, -1, 0];

interface Live {
  hp: number;
  statuses: StatusId[];
  ko: boolean;
}

/** Every animation frame for a scene: line-up, the beats, the winner's bounce. Pure. */
export function sceneFrames(scene: Scene): SceneFrame[] {
  const labels = sceneLabels(scene);
  const live: Live[] = scene.fighters.map((f) => ({ hp: f.maxHp, statuses: [], ko: false }));
  const toward = (i: number) => (scene.fighters[i]?.side === "attacker" ? 1 : -1);
  const frames: SceneFrame[] = [];
  const base = (): FighterFrame[] =>
    live.map((s) => ({
      dx: 0,
      dy: 0,
      flash: "none",
      visible: s.ko ? 0 : 1,
      hp: s.hp,
      status: s.ko ? null : (s.statuses.at(-1) ?? null),
      statusDrop: 0,
    }));
  const push = (
    beat: number,
    caption: string,
    edit: (f: FighterFrame[]) => FramePopup[] = () => [],
  ) => {
    const fighters = base();
    const popups = edit(fighters);
    frames.push({ beat, fighters, popups, caption });
  };
  const lerp = (from: number, to: number, t: number) => Math.round(from + (to - from) * t);

  push(-1, sceneTextLines(scene)[0] ?? "");
  scene.beats.forEach((beat, bi) => {
    const caption = beatText(beat, labels);
    switch (beat.kind) {
      case "hit": {
        const before = live[beat.target]?.hp ?? 0;
        const tone: PopupTone = beat.crit ? "crit" : "dmg";
        const text = String(beat.damage);
        for (let t = 0; t < 6; t++) {
          push(bi, caption, (f) => {
            const actor = f[beat.actor];
            const target = f[beat.target];
            if (actor && t < LUNGE.length) actor.dx = (LUNGE[t] ?? 0) * toward(beat.actor);
            if (target) {
              target.hp = t < 2 ? before : lerp(before, beat.hpAfter, Math.min(1, (t - 1) / 3));
              if (t === 2) target.flash = "white";
              if (t === 3) target.dx = toward(beat.target) * -1;
            }
            return t >= 2 ? [{ fighter: beat.target, text, tone, rise: RISE[t - 2] ?? 6 }] : [];
          });
        }
        const s = live[beat.target];
        if (s) s.hp = beat.hpAfter;
        break;
      }
      case "miss":
        for (let t = 0; t < 5; t++) {
          push(bi, caption, (f) => {
            const actor = f[beat.actor];
            if (actor && t < LUNGE.length) actor.dx = (LUNGE[t] ?? 0) * toward(beat.actor);
            return t >= 2
              ? [{ fighter: beat.target, text: beat.text, tone: "miss", rise: RISE[t - 2] ?? 6 }]
              : [];
          });
        }
        break;
      case "chip":
      case "heal": {
        const before = live[beat.actor]?.hp ?? 0;
        const heal = beat.kind === "heal";
        const text = heal ? `+${beat.amount}` : String(beat.damage);
        for (let t = 0; t < 4; t++) {
          push(bi, caption, (f) => {
            const me = f[beat.actor];
            if (me) {
              me.hp = lerp(before, beat.hpAfter, (t + 1) / 4);
              if (t === 0) me.flash = heal ? "heal" : "white";
            }
            return [{ fighter: beat.actor, text, tone: heal ? "heal" : "dmg", rise: RISE[t] ?? 6 }];
          });
        }
        const s = live[beat.actor];
        if (s) s.hp = beat.hpAfter;
        break;
      }
      case "status": {
        const s = live[beat.actor];
        if (s) {
          s.statuses = s.statuses.filter((id) => id !== beat.status);
          if (beat.on) s.statuses.push(beat.status);
        }
        const drops = beat.on ? [4, 2, 0] : [0, 0];
        for (const drop of drops) {
          push(bi, caption, (f) => {
            const me = f[beat.actor];
            if (me && beat.on) me.statusDrop = drop;
            return [];
          });
        }
        break;
      }
      case "stage":
        for (let t = 0; t < 3; t++) {
          push(bi, caption, () => [
            {
              fighter: beat.actor,
              text: beat.up ? "^" : "v",
              tone: beat.up ? "up" : "down",
              rise: RISE[t] ?? 6,
            },
          ]);
        }
        break;
      case "field":
        push(bi, caption);
        push(bi, caption);
        break;
      case "ko":
        for (const v of FADE) {
          push(bi, caption, (f) => {
            const me = f[beat.actor];
            if (me) {
              me.visible = v;
              me.hp = 0;
              me.status = null;
            }
            return [];
          });
        }
        if (live[beat.actor]) {
          const s = live[beat.actor] as Live;
          s.ko = true;
          s.hp = 0;
          s.statuses = [];
        }
        break;
    }
  });
  const outcome = sceneTextLines(scene).at(-1) ?? "";
  for (const dy of BOUNCE) {
    push(scene.beats.length, outcome, (f) => {
      f.forEach((me, i) => {
        if (scene.fighters[i]?.side === scene.winner && me.visible > 0) me.dy = dy;
      });
      return [];
    });
  }
  return frames;
}
