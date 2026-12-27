import { z } from "zod";

// Login accounts use 32 alphanumeric characters. The database also assigns
// UUIDs when an account is provisioned without a supplied identifier.
export const accountId = z.union([
  z.uuid(),
  z.string().regex(/^[a-zA-Z0-9]{32}$/u),
]);
