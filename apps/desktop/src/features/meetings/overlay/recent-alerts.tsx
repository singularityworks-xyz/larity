import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { ALERT_CATEGORY_META, type MeetingAlert } from "../alerts/types";

export function RecentAlerts({ alerts }: { alerts: MeetingAlert[] }) {
  const rail = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string>();
  const index = Math.max(
    0,
    alerts.findIndex((a) => a.id === selected)
  );
  const wheelUntil = useRef(0);
  const first = alerts[0]?.id;
  useLayoutEffect(() => {
    const node = rail.current;
    if (node && first && node.scrollLeft < 2) {
      node.scrollLeft = 0;
      setSelected(undefined);
    }
  }, [first]);
  function go(to: number) {
    const node = rail.current;
    const card = node?.children[to] as HTMLElement | undefined;
    if (!(node && card)) {
      return;
    }
    node.scrollTo({
      left: card.offsetLeft,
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
          <ChevronLeft size={15} />
        </button>
        <button
          aria-label="Older alert"
          disabled={index === alerts.length - 1}
          onClick={() => go(index + 1)}
          type="button"
        >
          <ChevronRight size={15} />
        </button>
      </div>
      <div
        className="recent-rail"
        onScroll={(event) => {
          const node = event.currentTarget;
          const step = (node.children[1] as HTMLElement | undefined)
            ?.offsetLeft;
          if (step) {
            setSelected(alerts[Math.round(node.scrollLeft / step)]?.id);
          }
        }}
        onWheel={(event) => {
          if (
            Math.abs(event.deltaY) <= Math.abs(event.deltaX) ||
            event.ctrlKey
          ) {
            return;
          }
          const card = (event.target as HTMLElement).closest("article");
          if (card && card.scrollHeight > card.clientHeight) {
            return;
          }
          const now = performance.now();
          if (now > wheelUntil.current) {
            go(index + Math.sign(event.deltaY));
          }
          wheelUntil.current = now + 160;
        }}
        ref={rail}
      >
        {alerts.map((alert, i) => (
          <article
            className="recent-card"
            data-current={index === i}
            data-severity={alert.severity}
            key={alert.id}
          >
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
          </article>
        ))}
      </div>
    </section>
  );
}
