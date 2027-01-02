import { prisma } from "@larity/db/client";
import type { SessionConnection } from "../../transport/types";

export function readWithdrawals({ socket, role, userId }: SessionConnection) {
  const { sessionId, orgId } = socket.data;
  return prisma.$queryRaw<{ id: string }[]>`
    SELECT receipt.value->>'id' AS id
    FROM meeting_runtimes room
    JOIN meetings m ON m.id=room."meetingId"
    JOIN clients c ON c.id=m."clientId" AND c."orgId"=${orgId}
    JOIN meeting_participants viewer ON viewer."meetingId"=m.id
      AND viewer."userId"=${userId}
      AND viewer.role::text=${role === "host" ? "HOST" : "PARTICIPANT"}
    JOIN canonical_turns edit ON edit."meetingId"=m.id AND edit.revision=1
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(edit.analysis#>'{outcome,corrections}')='array'
      THEN edit.analysis#>'{outcome,corrections}' ELSE '[]'::jsonb END
    ) AS correction(value)
    JOIN canonical_turns prior ON prior."meetingId"=m.id AND prior.revision=1
      AND prior."turnId"=correction.value->>'utteranceId'
      AND prior."offsetSamples"<edit."offsetSamples"
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(prior.analysis#>'{outcome,delivered}')='array'
      THEN prior.analysis#>'{outcome,delivered}' ELSE '[]'::jsonb END
      ||
      CASE WHEN jsonb_typeof(prior.analysis#>'{outcome,undelivered}')='array'
      THEN prior.analysis#>'{outcome,undelivered}' ELSE '[]'::jsonb END
    ) AS receipt(value)
    WHERE room."sessionId"=${sessionId} AND room.state IN ('LIVE','DRAINING')
      AND room."alertsStopped"=false
      AND receipt.value->>'claimIndex'=correction.value->>'claimIndex'
      AND receipt.value->>'category'<>'information_risk'
      AND COALESCE(receipt.value->>'id','')<>''
      AND (
        receipt.value->>'targetUserId'=${userId}
        OR (receipt.value->>'targetUserId' IS NULL
          AND receipt.value->>'category' NOT IN ('self_contradiction','risky_commitment','tone_warning'))
      )
    ORDER BY edit."offsetSamples" DESC
    LIMIT 256`;
}
