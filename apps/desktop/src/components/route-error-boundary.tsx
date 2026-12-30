import {
  type ErrorResponse,
  useRevalidator,
  useRouteError,
} from "react-router-dom";

import { createLogger } from "../lib/logger";

const logger = createLogger("route-error");

const NETWORK_ERROR_INDICATORS = [
  "Unable to verify your session",
  "Unable to reach the server",
  "Request timed out",
  "Load failed",
  "Failed to fetch",
  "NetworkError",
  "Network request failed",
  "Connection refused",
];

function isNetworkError(message: string): boolean {
  return NETWORK_ERROR_INDICATORS.some((indicator) =>
    message.includes(indicator)
  );
}

function isErrorResponse(error: unknown): error is ErrorResponse {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    "statusText" in error
  );
}

export function RouteErrorBoundary() {
  const error = useRouteError();
  const retry = useRevalidator();

  let message = "An unexpected error occurred";
  let status: number | undefined;
  let isNetwork = false;

  if (isErrorResponse(error)) {
    status = error.status;
    message = error.statusText || message;
  } else if (error instanceof Error) {
    message = error.message;
    isNetwork = isNetworkError(message);
  } else if (typeof error === "string") {
    message = error;
    isNetwork = isNetworkError(message);
  }

  const retryLabel = retry.state === "loading" ? "Retrying…" : "Try again";
  logger.error("Route failed", { status, isNetwork });

  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center bg-bg p-6 text-fg"
      role="alert"
    >
      <h1 className="mb-2 font-semibold text-xl">
        {isNetwork ? "Connection unavailable" : "Something went wrong"}
      </h1>
      <p className="max-w-md text-center text-fg-muted text-sm">
        {isNetwork
          ? "Check your connection and try again. If the problem continues, the service may be temporarily unavailable."
          : message}
      </p>
      {status !== undefined && (
        <p className="mt-1 text-fg-muted text-xs">Status: {status}</p>
      )}
      <button
        className="mt-4 rounded-md bg-fg px-4 py-2 text-bg text-sm hover:opacity-90"
        disabled={retry.state === "loading"}
        onClick={() =>
          isNetwork ? retry.revalidate() : window.location.reload()
        }
        type="button"
      >
        {isNetwork ? retryLabel : "Reload"}
      </button>
    </div>
  );
}
