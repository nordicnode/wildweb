import {
  CREATURE_STATS,
  type CreatureProgressFields,
  readProgress,
  STAT7_KEYS,
  STAT7_NAMES,
  type Stat7Key,
  trainingTotal,
} from "@wildweb/shared";

// The Train spot (ADR-0141, cohesion audit #3): one plain-words line on every
// creature that says where its training points went, how many are still to
// spend, and — when none were spent yet — how to earn them. Pure model and a
// small text node so it can be unit-tested; the panel renders it with existing
// classes. A drawn Train spot is a graphics follow-up (see the Code agent log).

export interface TrainSpotRow {
  key: Stat7Key;
  name: string;
  points: number;
}

export interface TrainSpotModel {
  /** "Bite +8, Vigor +4" (stats with points, in stat order), or empty when none. */
  trainedText: string;
  /** "Trained: Bite +8, Vigor +4 (12 of 120 points spent)". */
  line: string;
  /** One plain-words line for what to do next; always set. */
  hint: string;
  spent: number;
  unspent: number;
  rows: TrainSpotRow[];
}

const STAT_LABELS: Record<Stat7Key, string> = STAT7_NAMES;

export function trainSpotModel(creature: CreatureProgressFields): TrainSpotModel {
  const progress = readProgress(creature);
  const rows: TrainSpotRow[] = STAT7_KEYS.map((key) => ({
    key,
    name: STAT_LABELS[key],
    points: progress.tp[key] ?? 0,
  })).filter((row) => row.points > 0);
  const spent = trainingTotal(progress.tp);
  const unspent = progress.tpUnspent;
  const cap = CREATURE_STATS.tpTotal;
  const trainedText = rows.map((row) => `${row.name} +${row.points}`).join(", ");
  const line =
    spent > 0
      ? `Trained: ${trainedText} (${spent} of ${cap} points spent)`
      : "Trained: no points spent yet";
  let hint: string;
  if (spent >= cap) {
    hint = "Training is full — every stat is at its cap.";
  } else if (unspent > 0) {
    hint = "Tap + on a stat to spend it.";
  } else {
    hint = "Earn training points by winning battles, levelling up and finishing weekly quests.";
  }
  return { trainedText, line, hint, spent, unspent, rows };
}

/** The full Train line: where the points went, then what to do next. */
export function trainSpotText(creature: CreatureProgressFields): string {
  const model = trainSpotModel(creature);
  return `${model.line}. ${model.hint}`;
}

/** A text-only Train spot node with existing panel classes (no art). */
export function renderTrainSpot(creature: CreatureProgressFields): HTMLElement {
  const model = trainSpotModel(creature);
  const wrap = document.createElement("div");
  wrap.className = "tend-note train-spot";
  wrap.dataset.trainSpot = String(model.spent);
  const line = document.createElement("p");
  line.textContent = model.line;
  line.dataset.trainLine = "";
  const hint = document.createElement("p");
  hint.textContent = model.hint;
  hint.dataset.trainHint = "";
  wrap.append(line, hint);
  return wrap;
}
