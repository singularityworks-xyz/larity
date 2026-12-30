import { CONTROL_URL } from "./env";
import { queryClient } from "./query";
import { requestDeadline } from "./request-deadline";
import {
  clearStoredSessionToken,
  getStoredSessionToken,
} from "./session-token";

const API_PREFIX = "/api";
const controlUrl = CONTROL_URL;

interface ApiEnvelope<T> {
  data?: T;
  error?: string;
  message?: string;
  success: boolean;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

import { isTauri } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }

  const token = getStoredSessionToken();
  const automatic = !!token && !headers.has("Authorization");
  if (automatic) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const fetchFn = isTauri() ? tauriFetch : fetch;
  const deadline = requestDeadline(20_000, init.signal);
  const { signal } = deadline;
  let response: Response;
  let text: string;
  try {
    response = await fetchFn(`${controlUrl}${API_PREFIX}${path}`, {
      ...init,
      headers,
      signal,
      credentials: "include",
    });
    text = await response.text();
  } catch {
    if (init.signal?.aborted) {
      throw new ApiError("Request cancelled", 0, "ABORTED");
    }
    if (signal.aborted) {
      throw new ApiError("Request timed out", 0, "TIMEOUT");
    }
    throw new ApiError("Unable to reach the server", 0, "NETWORK");
  } finally {
    deadline.dispose();
  }
  if (
    response.status === 401 &&
    automatic &&
    token === getStoredSessionToken()
  ) {
    await clearStoredSessionToken();
    queryClient.clear();
    window.dispatchEvent(new Event("larity:expired"));
  }
  return parseEnvelope<T>(response, text);
}

export function parseEnvelope<T>(
  response: Pick<Response, "status" | "ok">,
  text: string
): T {
  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }
  let payload: ApiEnvelope<T>;
  try {
    payload = JSON.parse(text);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Expected an API envelope");
    }
  } catch {
    throw new ApiError(
      "Invalid server response",
      response.status,
      "INVALID_RESPONSE"
    );
  }
  if (!response.ok) {
    const message =
      payload.message ??
      payload.error ??
      `Request failed with ${response.status}`;
    throw new ApiError(message, response.status, payload.error);
  }

  if (!payload.success || payload.data === undefined) {
    const message = payload.message ?? payload.error ?? "Request failed";
    throw new ApiError(message, response.status, payload.error);
  }

  return payload.data;
}

export const api = {
  get<T>(path: string, init?: RequestInit): Promise<T> {
    return apiRequest<T>(path, { ...init, method: "GET" });
  },
  post<T>(path: string, body?: unknown, init?: RequestInit): Promise<T> {
    return apiRequest<T>(path, {
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
      ...init,
    });
  },
  patch<T>(path: string, body?: unknown): Promise<T> {
    return apiRequest<T>(path, {
      method: "PATCH",
      body: body ? JSON.stringify(body) : undefined,
    });
  },
  delete<T>(path: string): Promise<T> {
    return apiRequest<T>(path, { method: "DELETE" });
  },
};
