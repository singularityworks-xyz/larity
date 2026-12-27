import { personalCategory } from "@larity/contracts/alerts";
import type { SpeakerIdentity } from "../transcript/utterances/types";
import type { AlertCategory, AlertRouting } from "./types";

export interface RoutingInput {
  category: AlertCategory;
  speaker: SpeakerIdentity;
  viewerUserId: string;
}

export function resolveAlertRouting(input: RoutingInput): AlertRouting {
  return personalCategory(input.category) ? "personal" : "shared";
}

export function resolveTargetUserId(input: RoutingInput): string | undefined {
  const routing = resolveAlertRouting(input);

  if (routing === "personal" || routing === "both") {
    return input.speaker.type === "TEAM" && input.speaker.confidence > 0
      ? input.speaker.userId
      : undefined;
  }

  return;
}

export function resolveFullRouting(input: RoutingInput): {
  routing: AlertRouting;
  targetUserId?: string;
} {
  const routing = resolveAlertRouting(input);
  const targetUserId = resolveTargetUserId(input);
  return { routing, targetUserId };
}
