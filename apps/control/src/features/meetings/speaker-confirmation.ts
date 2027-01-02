import { remoteIndex } from "@larity/contracts/speakers";
import { prisma } from "@larity/db/client";

interface ContactSelection {
  actorId: string;
  clientMemberId: string;
  index: string;
  meetingOrSession: string;
}

// Keep the durable record as a directory ID. Resolve the name against
// the owning client on each reload so a deleted contact stays deleted.
export async function confirmContact(input: ContactSelection) {
  const { actorId, clientMemberId, meetingOrSession } = input;
  const index = remoteIndex(input.index);
  if (index === null) {
    return null;
  }
  const speakerId = `spk_${index}`;
  const indices = JSON.stringify([index]);
  const record = JSON.stringify({ [index]: clientMemberId });
  // Every current turn using this slot must be an external voice.
  // An earlier anonymous turn cannot override later team identification.
  // bool_and returns null for an unseen slot. Merge only this one key.
  const [confirmed] = await prisma.$queryRaw<Array<{ sessionId: string }>>`
   UPDATE meetings m
   SET "speakerMappings" = (COALESCE(m."speakerMappings",'{}'::jsonb) - ${speakerId}::text) || ${record}::jsonb
   FROM meeting_runtimes r, clients c, users u, meeting_participants p, client_members cm
   WHERE r."meetingId"=m.id AND r.state='LIVE' AND r."sessionId" IS NOT NULL
    AND (m.id=${meetingOrSession} OR r."sessionId"=${meetingOrSession})
    AND c.id=m."clientId" AND u.id=${actorId} AND u."orgId"=c."orgId"
    AND p."meetingId"=m.id AND p."userId"=u.id AND p.role IN ('PARTICIPANT','HOST')
    AND cm.id=${clientMemberId} AND cm."clientId"=c.id
    -- An idle speaker's latest role can be newer than every saved turn.
    -- Prefer the numeric slot, as on rehydration, over the legacy speaker ID.
    AND COALESCE(
      m."speakerMappings"->${String(index)}::text,
      m."speakerMappings"->${speakerId}::text
    )->'speaker'->>'type' IS DISTINCT FROM 'TEAM'
    AND (
      SELECT bool_and(COALESCE(
        t.speaker->>'speakerId'=${speakerId} AND t.speaker->>'type'='EXTERNAL'
        AND t.speaker->>'userId' IS NULL AND t.speaker->>'isCurrentUser'='false'
        AND t.speaker->'diarizationIndices'=${indices}::jsonb, false))
      FROM canonical_turns t
      WHERE t."meetingId"=m.id AND t.channel=1
       AND (t.speaker->'diarizationIndices' @> ${indices}::jsonb OR t.speaker->>'speakerId'=${speakerId})
       AND NOT EXISTS (SELECT 1 FROM canonical_turns newer WHERE newer."meetingId"=m.id AND newer."turnId"=t."turnId" AND newer.revision>t.revision)
    )
   RETURNING r."sessionId"`;
  return confirmed ? { sessionId: confirmed.sessionId, index } : null;
}
