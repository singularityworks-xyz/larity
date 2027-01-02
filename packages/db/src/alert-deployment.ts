import { resolveAlertContract } from "./alert-profile";

// A service starts with a single immutable configuration. Reloading it
// requires a new process, which must still acquire the matching lease.
export const alertDeployment = Object.freeze(resolveAlertContract(process.env));
