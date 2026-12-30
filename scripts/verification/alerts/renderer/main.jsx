import { alertAcknowledgement } from "@larity/contracts/alerts";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { mapBackendUtteranceToLive } from "../../../../apps/desktop/src/features/meetings/live/mappers";
import { upsertLiveUtterance } from "../../../../apps/desktop/src/features/meetings/live/transcript-state";
import { TranscriptStream } from "../../../../apps/desktop/src/features/meetings/live/transcript-stream";
import "./desktop.css";
import { mapBackendAlertToMeetingAlert } from "../../../../apps/desktop/src/features/meetings/alerts/mapper";
import { useAlertQueue } from "../../../../apps/desktop/src/features/meetings/alerts/use-alert-queue";
import { AlertRegion } from "../../../../apps/desktop/src/features/meetings/overlay/alert-region";
import { observeDisplay, observeRemoval } from "../display.js";

const channel = new WebSocket(`ws://${location.host}/events${location.search}`);
const panels = new Map();
const order = [];
const send = (data) => channel.send(JSON.stringify(data));

function Panel({ viewer, root }) {
  const queue = useAlertQueue({
    ...viewer,
    disableExpiry: viewer.disableExpiry ?? true,
  });
  const [expandedId, setExpandedId] = useState(null);
  const [turns, setTurns] = useState([]);
  const [muted, setMuted] = useState(false);
  const [barrier, setBarrier] = useState(null);
  useEffect(() => {
    const stop = observeDisplay(root, ({ id, renderedMs, reasonBox }) =>
      send({
        type: "display",
        reasonBox,
        viewer: viewer.userId,
        id,
        at: performance.timeOrigin + renderedMs,
      })
    );
    return stop;
  }, [viewer, root]);
  useEffect(() => {
    panels.set(viewer.userId, {
      queue,
      viewer,
      root,
      setMuted,
      setBarrier,
      setTurns,
    });
    barrier?.complete();
    return () => {
      panels.delete(viewer.userId);
    };
  }, [viewer, root, queue, barrier]);
  return (
    <>
      <AlertRegion
        alertsMuted={muted}
        expanded={queue.expanded}
        expandedAlertId={expandedId}
        groupSize={queue.groupSize}
        onDismiss={queue.dismissAlert}
        onToggleExpand={setExpandedId}
        onToggleGroup={queue.toggleGroup}
        visibleAlerts={queue.visibleAlerts}
      />
      {turns.length > 0 && (
        <TranscriptStream
          meetingStartedAtMs={0}
          onConsumedScrollTarget={() => undefined}
          scrollTargetId={null}
          utterances={turns}
        />
      )}
    </>
  );
}
function mount(viewers) {
  for (const viewer of viewers) {
    order.push(viewer.userId);
    const shell = document.createElement("section");
    shell.className = viewer.dark ? "dark" : "";
    shell.style.cssText = `display:flex;flex-direction:column;width:${viewer.width ?? 376}px;height:${(viewer.height ?? 480) - 110}px;margin:8px;background:var(--bg);color:var(--text-primary)`;
    document.getElementById("panels").append(shell);
    createRoot(shell).render(
      <StrictMode>
        <Panel root={shell} viewer={viewer} />
      </StrictMode>
    );
  }
  const ready = () => {
    if (panels.size === viewers.length) {
      send({ type: "ready" });
    } else {
      requestAnimationFrame(ready);
    }
  };
  requestAnimationFrame(ready);
}

function snapshot() {
  return order
    .map((id) => panels.get(id))
    .map(({ queue, root, viewer }) => ({
      viewer: viewer.userId,
      ids: [...root.querySelectorAll("[data-live-alert-id]")].map(
        (card) => card.dataset.liveAlertId
      ),
      visibleReasons: [...root.querySelectorAll("[data-alert-reason]")]
        .filter((reason) => {
          const box = reason.getBoundingClientRect();
          const viewport = reason
            .closest("[data-live-alert-id]")
            .parentElement.getBoundingClientRect();
          const panel = root.getBoundingClientRect();
          return (
            box.height > 0 &&
            box.top >= Math.max(viewport.top, panel.top, 0) - 1 &&
            box.bottom <=
              Math.min(viewport.bottom, panel.bottom, innerHeight) + 1
          );
        })
        .map(
          (reason) => reason.closest("[data-live-alert-id]").dataset.liveAlertId
        ),
      history: queue.alertHistory.map((alert) => alert.id),
      speakers: [...root.querySelectorAll("[data-transcript-speaker]")].map(
        (chip) => chip.textContent
      ),
      text: root.innerText,
      width: root.clientWidth,
      styled: root.querySelector("fieldset")
        ? getComputedStyle(root.querySelector("fieldset")).display === "flex"
        : null,
      overflowing: [...root.querySelectorAll("div,fieldset")]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
      overflow: [...root.querySelectorAll("div,fieldset")].some(
        (el) => el.scrollWidth > el.clientWidth + 1
      ),
      pending: queue.pendingCount,
    }));
}

channel.onmessage = async ({ data }) => {
  const packet = JSON.parse(data);
  if (packet.type === "mount") {
    mount(packet.viewers);
    return;
  }
  if (packet.type === "snapshot") {
    // Observe after React committed all actions already queued for each viewer.
    // The separate display observer is intentionally independent of this barrier.
    await Promise.all(
      order.map(
        (id) =>
          new Promise((complete) => panels.get(id).setBarrier({ complete }))
      )
    );
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        send({ type: "snapshot", panels: snapshot() })
      )
    );
    return;
  }
  const panel = panels.get(packet.viewer);
  if (!panel) {
    return;
  }
  const { queue, viewer, root, setMuted } = panel;
  switch (packet.type) {
    case "turn": {
      const { turn } = packet;
      if (turn.sessionId === viewer.sessionId) {
        const incoming = mapBackendUtteranceToLive(turn, viewer.userId);
        panel.setTurns((prev) => upsertLiveUtterance(prev, incoming));
      }
      break;
    }
    case "showReason": {
      const card = [...root.querySelectorAll("[data-live-alert-id]")].find(
        (el) => el.dataset.liveAlertId === packet.id
      );
      card
        ?.querySelector("[data-alert-reason]")
        ?.scrollIntoView({ block: "center" });
      break;
    }
    case "dismiss": {
      const card = [...root.querySelectorAll("[data-live-alert-id]")].find(
        (el) => el.dataset.liveAlertId === packet.id
      );
      if (card) {
        [...card.querySelectorAll("button")]
          .find((el) => el.textContent.includes("Dismiss"))
          ?.click();
      }
      break;
    }
    case "toggle":
      root.querySelector("fieldset>button")?.click();
      break;
    case "mute":
      setMuted(packet.value);
      break;
    case "clear":
      queue.clearAll();
      break;
    case "event": {
      const event = packet.event;
      if (event.type === "alert_retracted") {
        observeRemoval(root, event.id, (status) =>
          send({
            type: "removal",
            viewer: viewer.userId,
            id: event.id,
            sequence: packet.sequence,
            status,
            at: performance.timeOrigin + performance.now(),
          })
        );
        queue.retractAlert(event.id);
      } else if (event.type === "alert") {
        const alert = mapBackendAlertToMeetingAlert(event, viewer);
        if (!alert) {
          return;
        }
        queue.addAlert(alert);
      } else {
        return;
      }
      const receipt = alertAcknowledgement(event);
      if (receipt) {
        send({ type: "accepted", viewer: viewer.userId, receipt });
      }
      break;
    }
    default:
      break;
  }
};
document.getElementById("panels").style.cssText =
  "display:flex;align-items:flex-start";
