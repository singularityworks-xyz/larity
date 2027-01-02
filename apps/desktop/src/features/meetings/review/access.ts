function denied(error: unknown) {
  return (
    !!error &&
    typeof error === "object" &&
    "status" in error &&
    (error.status === 401 || error.status === 403 || error.status === 404)
  );
}

export function reviewAccess(
  status: { data: unknown; error: unknown; isFetchedAfterMount: boolean },
  insightsError: unknown
) {
  if (denied(status.error) || denied(insightsError)) {
    return "unavailable";
  }
  if (status.error || insightsError) {
    return "failed";
  }
  // Never show a previous visit's private content before the server verifies access.
  return status.isFetchedAfterMount && status.data ? "ready" : "checking";
}
export function retryReview(attempt: number, error: unknown) {
  return attempt < 1 && !denied(error);
}

export function reviewRefresh(settled: boolean, error: unknown) {
  if (denied(error)) {
    return false;
  }
  return settled || error ? 30_000 : 3000;
}
