import { useEffect, useRef } from "react";

export interface CaptureSample {
  level: number;
  receivedAt: number;
}

export function CaptureMeter({
  active,
  levels,
}: {
  active: boolean;
  levels: React.RefObject<[CaptureSample | null, CaptureSample | null]>;
}) {
  const mic = useRef<HTMLMeterElement>(null);
  const system = useRef<HTMLMeterElement>(null);

  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setInterval(() => {
      [mic.current, system.current].forEach((meter, index) => {
        const sample = levels.current[index];
        if (meter) {
          meter.value =
            sample && performance.now() - sample.receivedAt < 350
              ? sample.level
              : 0;
        }
      });
    }, 100);
    return () => clearInterval(timer);
  }, [active, levels]);

  if (!active) {
    return null;
  }
  return (
    <div className="live-capture-meters">
      <meter
        aria-label="Microphone signal"
        max={1}
        min={0}
        ref={mic}
        value={0}
      />
      <meter
        aria-label="System audio signal"
        max={1}
        min={0}
        ref={system}
        value={0}
      />
    </div>
  );
}
