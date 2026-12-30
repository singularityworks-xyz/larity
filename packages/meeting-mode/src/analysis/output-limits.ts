// Share request reservations with the account capacity planner. Actual
// usage and cost still depend on the tokens returned by each invocation.
export const classifierOutputLimit = 1024;
export function decisionOutputLimit(paired: boolean) {
  return paired ? 1536 : 512;
}
