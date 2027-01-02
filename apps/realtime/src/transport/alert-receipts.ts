import type { AlertAcknowledgement } from "@larity/contracts/alerts";
import { incrementCounter, recordHistogram } from "@larity/stt/metrics";
import type { SessionConnection } from "./types";

type Result = "accepted" | "timeout" | "dropped";
interface Pending {
  deliveryId: string;
  finish: (result: Result) => void;
  id: string;
  result: Promise<Result>;
}
interface Receiver {
  closed: boolean;
  confirmed: Map<string, { deliveryId: string; started: number } | null>;
  pending: Map<string, Pending>;
}

const receivers = new WeakMap<SessionConnection, Receiver>();
const pendingLimit = 32;
const recentLimit = 256;
function receiver(connection: SessionConnection) {
  let state = receivers.get(connection);
  if (!state) {
    state = { closed: false, confirmed: new Map(), pending: new Map() };
    receivers.set(connection, state);
  }
  return state;
}

export function receiveAlertVisibility(
  connection: SessionConnection,
  receipt: AlertAcknowledgement
) {
  const state = receivers.get(connection);
  const key = `alert:${receipt.id}`;
  const confirmation = state?.confirmed.get(key);
  if (
    !state ||
    state.closed ||
    connection.socket.data.membershipCheck ||
    confirmation?.deliveryId !== receipt.deliveryId ||
    state.confirmed.has(`alert_retracted:${receipt.id}`) ||
    state.pending.has(`alert_retracted:${receipt.id}`)
  ) {
    return;
  }
  state.confirmed.set(key, null);
  incrementCounter("realtime.alert_visible_total");
  recordHistogram(
    "realtime.alert_visible_ms",
    performance.now() - confirmation.started
  );
}

export function closeAlertReceipts(connection?: SessionConnection) {
  if (!connection) {
    return;
  }
  const state = receiver(connection);
  state.closed = true;
  for (const pending of state.pending.values()) {
    pending.finish("dropped");
  }
}
export function receiveAlertReceipt(
  connection: SessionConnection,
  receipt: AlertAcknowledgement
) {
  const state = receivers.get(connection);
  if (!state || state.closed || connection.socket.data.membershipCheck) {
    return;
  }
  for (const pending of state.pending.values()) {
    if (
      pending.id === receipt.id &&
      pending.deliveryId === receipt.deliveryId
    ) {
      pending.finish("accepted");
      return;
    }
  }
}

export interface AlertMessage {
  id: string;
  type: "alert" | "alert_retracted";
}

function remember(
  state: Receiver,
  key: string,
  display: { deliveryId: string; started: number } | null
) {
  state.confirmed.set(key, display);
  if (state.confirmed.size > recentLimit) {
    const oldest = state.confirmed.keys().next().value;
    if (oldest) {
      state.confirmed.delete(oldest);
    }
  }
}

export function offerAlert(
  connection: SessionConnection,
  message: AlertMessage,
  timeoutMs: number
): Promise<Result> {
  const state = receiver(connection);
  const key = `${message.type}:${message.id}`;
  const { socket } = connection;
  if (state.closed || socket.data.membershipCheck) {
    return Promise.resolve("dropped");
  }
  if (state.confirmed.has(key)) {
    return Promise.resolve("accepted");
  }
  const prior = state.pending.get(key);
  if (prior) {
    return prior.result;
  }
  const withdrawn = `alert_retracted:${message.id}`;
  if (
    state.pending.size >= pendingLimit ||
    (message.type === "alert" &&
      (state.confirmed.has(withdrawn) || state.pending.has(withdrawn)))
  ) {
    return Promise.resolve("dropped");
  }
  const deliveryId = crypto.randomUUID();
  const started = performance.now();
  const { promise, resolve } = Promise.withResolvers<Result>();
  const finish = (result: Result) => {
    if (state.pending.get(key)?.deliveryId !== deliveryId) {
      return;
    }
    clearTimeout(timer);
    state.pending.delete(key);
    if (result === "accepted") {
      remember(
        state,
        key,
        message.type === "alert" ? { deliveryId, started } : null
      );
      incrementCounter("realtime.alert_ack_total");
      recordHistogram("realtime.alert_ack_ms", performance.now() - started);
    } else if (result === "timeout") {
      incrementCounter("realtime.alert_ack_timeout_total");
    }
    resolve(result);
  };
  const timer = setTimeout(() => finish("timeout"), timeoutMs);
  state.pending.set(key, {
    deliveryId,
    id: message.id,
    finish,
    result: promise,
  });
  try {
    socket.send(JSON.stringify({ ...message, deliveryId }));
  } catch {
    finish("dropped");
  }
  return promise;
}
