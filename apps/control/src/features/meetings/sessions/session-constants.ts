import { TTL } from "@larity/db/redis/ttl";

// Session data may be refreshed by a live recording owner. Socket tickets
// always expire four hours after issuance.
export const SESSION_TTL = TTL.MEETING_SESSION;
export const SOCKET_TICKET_TTL = 4 * 60 * 60;
