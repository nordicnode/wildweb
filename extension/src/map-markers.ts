import {
  type EventMarker,
  eventMarkers,
  type HeartMarker,
  heartMapMarkers,
  type Quest,
  type QuestCounters,
  type QuestMarker,
  questMarkers,
  type WorldPulse,
} from "@wildweb/shared";

// Pins for the Hub map (ADR-0221, audit #12): today's quests, the real-world
// events active now and this week's Blight Hearts, all from the cached pulse
// and the player's own quests. Dom-free so it is unit tested; the map layer
// draws them.

export interface MapMarkers {
  quests: QuestMarker[];
  events: EventMarker[];
  hearts: HeartMarker[];
}

export function mapMarkers(input: {
  pulse: WorldPulse | null;
  nowMs: number;
  quests: readonly Quest[];
  counters?: QuestCounters;
}): MapMarkers {
  const pulse = input.pulse;
  return {
    quests: questMarkers(input.quests, input.counters ?? {}),
    events: eventMarkers(pulse, input.nowMs),
    hearts: heartMapMarkers(pulse?.state.blight?.hearts ?? []),
  };
}
