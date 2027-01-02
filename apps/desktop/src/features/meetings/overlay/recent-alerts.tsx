import { ChevronDown, ChevronUp } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { ALERT_CATEGORY_META, type MeetingAlert } from "../alerts/types";

// Snap targets stay in normal flow. Only their contents move, so projecting
// the deck never changes the scroll range or the trackpad's momentum.
const height = 120;
const edges = [height, 206, 261, 283, 294];
// Shared slopes at each depth avoid a speed change as a card takes the lead.
const slopes = [height, 69, 34, 14, 9];
function edge(depth: number) {
  if (depth <= 0) {
    return height * (1 + depth);
  }
  const i = Math.min(3, Math.floor(depth));
  const start = edges[i] ?? height;
  const t = Math.min(1, depth - i);
  const delta = (edges[i + 1] ?? start) - start;
  return (
    start +
    delta * t * t * (3 - 2 * t) +
    (slopes[i] ?? 0) * t * (1 - t) ** 2 -
    (slopes[i + 1] ?? 0) * t * t * (1 - t)
  );
}

function project(rail: HTMLDivElement) {
  const position = Math.max(
    0,
    Math.min(rail.children.length - 1, rail.scrollTop / height)
  );
  const first = Math.floor(position);
  for (
    let i = Math.max(0, first - 1);
    i < Math.min(first + 6, rail.children.length);
    i++
  ) {
    const slot = rail.children[i] as HTMLElement;
    const card = slot.firstElementChild as HTMLElement;
    const content = card.firstElementChild as HTMLElement;
    const depth = i - position;
    const bottom = edge(depth);
    const overlap = Math.max(0, height - (bottom - edge(depth - 1)));
    const scale = 1 - 0.045 * Math.max(0, depth);
    card.style.transform = `translate3d(0,${bottom - height - depth * height}px,0) scale(${scale})`;
    card.style.opacity = String(
      Math.max(0, Math.min(1, 4 - depth, 1.15 - depth * 0.2))
    );
    content.style.transform = `translateY(${Math.max(0, height - (height - overlap) / scale)}px)`;
    content.style.opacity = String(Math.min(1, Math.max(0, 3 - depth)));
    const condensed = depth > 1.5;
    if (card.hasAttribute("data-condensed") !== condensed) {
      card.toggleAttribute("data-condensed", condensed);
    }
    const detail = content.lastElementChild as HTMLElement;
    detail.style.opacity = String(Math.max(0, 1 - depth * 1.5));
  }
  return Math.round(position);
}

export function RecentAlerts({ alerts }: { alerts: MeetingAlert[] }) {
  const rail = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const anchor = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const node = rail.current;
    if (!node) {
      return;
    }
    const keep = anchor.current;
    node.scrollTop = keep
      ? Math.max(
          0,
          alerts.findIndex((a) => a.id === keep)
        ) * height
      : 0;
    setIndex(project(node));
  }, [alerts]);
  function go(to: number) {
    rail.current?.scrollTo({
      top: to * height,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }
  if (!alerts.length) {
    return null;
  }
  return (
    <section aria-label="Dismissed alerts" className="recent-alerts">
      <div className="recent-head">
        <strong>Recently dismissed</strong>
        <span>
          {index + 1} / {alerts.length}
        </span>
        <button
          aria-label="Newer alert"
          disabled={index === 0}
          onClick={() => go(index - 1)}
          type="button"
        >
          <ChevronUp size={15} />
        </button>
        <button
          aria-label="Older alert"
          disabled={index === alerts.length - 1}
          onClick={() => go(index + 1)}
          type="button"
        >
          <ChevronDown size={15} />
        </button>
      </div>
      <div
        className="recent-rail"
        onScroll={(event) => {
          const active = project(event.currentTarget);
          anchor.current = active ? alerts[active]?.id : undefined;
          setIndex(active);
        }}
        ref={rail}
        style={{ height: edges[Math.min(3, alerts.length - 1)] }}
      >
        {alerts.map((alert, i) => (
          <div
            className="recent-slot"
            key={alert.id}
            style={{ height, zIndex: alerts.length - i }}
          >
            <article
              className="recent-card"
              data-current={index === i}
              data-severity={alert.severity}
            >
              <div className="recent-copy">
                <header>
                  <strong>{ALERT_CATEGORY_META[alert.category].title}</strong>
                  <time>
                    {new Date(alert.timestamp).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                </header>
                <h3>{alert.message || alert.title}</h3>
                <p>{alert.suggestion || alert.evidence?.reasoning}</p>
              </div>
            </article>
          </div>
        ))}
      </div>
    </section>
  );
}
