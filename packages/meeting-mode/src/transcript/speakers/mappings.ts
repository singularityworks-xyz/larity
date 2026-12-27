import { remoteIndex, speakerLabel } from "@larity/contracts/speakers";
import { prisma } from "@larity/db/client";
import { z } from "zod";
import {
  createDisputedSpeaker,
  createUnidentifiedSpeaker,
  type SpeakerIdentity,
} from "../utterances/types";
import type { SpeakerMapping } from "./types";

interface Member {
  id: string;
  name: string;
}
const numericIndex = /^(?:0|[1-9]\d{0,2}|1\d{3})$/u;
const confidence = z.number().min(0).max(1);
const storedMapping = z.object({
  clientMemberId: z.string().min(1).optional(),
  confidence,
  confirmedAt: z.number(),
  lastUtteranceTs: z.number(),
  diarizationIndex: z.int().nonnegative(),
  source: z
    .enum(["partial_provisional", "final_confirmed", "retroactive_vad"])
    .optional(),
  speaker: z.object({
    confidence,
    diarizationIndices: z.array(z.int().nonnegative()),
    isCurrentUser: z.boolean(),
    isHost: z.boolean().optional(),
    name: z.string().min(1),
    speakerId: z.string().min(1),
    userId: z.string().min(1).optional(),
    type: z.enum(["TEAM", "EXTERNAL"]),
  }),
});

function memberMapping(index: number, member: Member): SpeakerMapping {
  return {
    diarizationIndex: index,
    confidence: 1,
    confirmedAt: 0,
    lastUtteranceTs: 0,
    clientMemberId: member.id,
    speaker: {
      ...createUnidentifiedSpeaker(index),
      name: member.name,
      confidence: 1,
    },
  };
}

// Both the old sidebar (spk_1000) and the API (1000) stored member IDs
// beside serialized VAD mappings. Only the owning client can supply names.
export function readSpeakerMappings(raw: unknown, members: readonly Member[]) {
  const result = new Map<number, SpeakerMapping>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return result;
  }
  const roster = new Map(members.map((member) => [member.id, member]));
  for (const [key, value] of Object.entries(raw)) {
    const index = numericIndex.test(key) ? Number(key) : remoteIndex(key);
    if (
      index === null ||
      index === 999 ||
      index === 1999 ||
      (String(index) !== key && Object.hasOwn(raw, String(index)))
    ) {
      continue;
    }
    const mapping = parseStoredMapping(value, index, roster);
    if (mapping) {
      result.set(index, mapping);
    }
  }
  return result;
}

function parseStoredMapping(
  value: unknown,
  index: number,
  roster: Map<string, Member>
): SpeakerMapping | undefined {
  const parsed =
    typeof value === "string" ? undefined : storedMapping.safeParse(value).data;
  const memberId = typeof value === "string" ? value : parsed?.clientMemberId;
  if (memberId !== undefined) {
    const member = roster.get(memberId);
    if (member?.name.trim() && remoteIndex(String(index)) === index) {
      return memberMapping(index, member);
    }
    return;
  }
  if (
    parsed?.speaker.diarizationIndices.includes(index) &&
    parsed.speaker.diarizationIndices.includes(parsed.diarizationIndex)
  ) {
    // Older mic mappings could absorb a missing speaker label. Keep only
    // real voice numbers on the same track before restoring a teammate.
    const indices = parsed.speaker.diarizationIndices.filter(
      (i) => i !== 999 && i !== 1999
    );
    const channel = Math.floor(index / 1000);
    if (indices.some((i) => Math.floor(i / 1000) !== channel)) {
      return;
    }
    // Older role changes left the teammate's account on an external
    // mapping. Only a directory ID checked above can authorize a name.
    if (channel === 1 && parsed.speaker.type === "EXTERNAL") {
      parsed.diarizationIndex = index;
      parsed.speaker = {
        ...createUnidentifiedSpeaker(index),
        confidence: parsed.speaker.confidence,
      };
      return parsed;
    }
    parsed.speaker.diarizationIndices = indices;
    if (!indices.includes(parsed.diarizationIndex)) {
      parsed.diarizationIndex = index;
    }
    return parsed;
  }
}

// A delayed analysis may lose an identity, never acquire a new one from
// later mappings. Keep the original evidence and delivery receipts intact.
export function withoutRevokedIdentity(
  speaker: SpeakerIdentity,
  lookup: (index: number) => SpeakerMapping | undefined
): SpeakerIdentity {
  const indices = speaker.diarizationIndices;
  const revoked = indices.some((index) => {
    if (index < 1000 || index >= 1999) {
      return false;
    }
    const current = lookup(index);
    if (speaker.type === "TEAM") {
      return (
        current &&
        (current.speaker.type !== "TEAM" ||
          current.speaker.userId !== speaker.userId)
      );
    }
    if (speaker.userId) {
      return true;
    }
    return (
      speaker.confidence > 0 &&
      speaker.name !== speakerLabel(index) &&
      (!current?.clientMemberId || current.speaker.name !== speaker.name)
    );
  });
  return revoked
    ? createDisputedSpeaker(indices.length === 1 ? (indices[0] ?? 1999) : 1999)
    : speaker;
}

export async function currentMappings(sessionId: string) {
  const meeting = await prisma.meeting.findFirst({
    where: { runtime: { sessionId } },
    select: {
      speakerMappings: true,
      client: { select: { members: { select: { id: true, name: true } } } },
    },
  });
  return readSpeakerMappings(
    meeting?.speakerMappings,
    meeting?.client.members ?? []
  );
}

// Updating a single participant must not clobber an unrelated confirmation.
export async function saveRole(
  sessionId: string,
  mappings: SpeakerMapping[],
  actor: { actorId: string; orgId: string }
): Promise<boolean> {
  if (!(mappings.length && actor?.actorId && actor.orgId)) {
    return false;
  }
  const patch = JSON.stringify(
    Object.fromEntries(
      mappings.flatMap((mapping) =>
        mapping.speaker.diarizationIndices.map((key) => [
          key,
          mapping.clientMemberId ?? mapping,
        ])
      )
    )
  );
  // Check current membership and tenant in the same write. A socket grant
  // can outlive a demotion, removal or organization transfer.
  const changed = await prisma.$executeRaw`
   UPDATE meetings m SET "speakerMappings"=COALESCE(m."speakerMappings",'{}'::jsonb)||${patch}::jsonb
   FROM meeting_runtimes r, clients c, users u, meeting_participants p
   WHERE m.id=r."meetingId" AND r."sessionId"=${sessionId} AND r.state='LIVE'
     AND c.id=m."clientId" AND c."orgId"=${actor.orgId}
     AND u.id=${actor.actorId} AND u."orgId"=c."orgId"
     AND p."meetingId"=m.id AND p."userId"=u.id AND p.role='HOST'`;
  return changed === 1;
}
