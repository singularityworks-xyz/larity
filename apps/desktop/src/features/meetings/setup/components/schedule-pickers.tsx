import { ChevronLeft, ChevronRight } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function parse24HourTime(time24: string): {
  hour: number;
  minute: number;
  isPm: boolean;
} {
  const parts = time24.split(":");
  let hour24 = Number.parseInt(parts[0] || "12", 10);
  if (Number.isNaN(hour24)) {
    hour24 = 12;
  }
  const minute = Number.parseInt(parts[1] || "00", 10) || 0;
  const isPm = hour24 >= 12;
  let hour12 = hour24 % 12;
  if (hour12 === 0) {
    hour12 = 12;
  }
  return { hour: hour12, minute, isPm };
}

export function formatTo24HourTime(
  hour12: number,
  minute: number,
  isPm: boolean
): string {
  let h24 = hour12;
  if (isPm) {
    if (h24 < 12) {
      h24 += 12;
    }
  } else if (h24 === 12) {
    h24 = 0;
  }
  const hh = String(h24).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return `${hh}:${mm}`;
}

export interface CustomDatePickerProps {
  onChange: (val: string) => void;
  shortcuts: { label: string; value: string }[];
  value: string;
}

export function CustomDatePicker({
  value,
  onChange,
  shortcuts,
}: CustomDatePickerProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const [year, month, day] = useMemo((): [number, number, number] => {
    const parts = value.split("-").map((x) => Number.parseInt(x, 10));
    if (parts.length === 3 && !Number.isNaN(parts[0])) {
      return [parts[0] as number, (parts[1] ?? 1) - 1, parts[2] ?? 1];
    }
    const d = new Date();
    return [d.getFullYear(), d.getMonth(), d.getDate()];
  }, [value]);

  const [viewYear, setViewYear] = useState(year);
  const [viewMonth, setViewMonth] = useState(month);

  useEffect(() => {
    setViewYear(year);
    setViewMonth(month);
  }, [year, month]);

  const daysInMonth = useMemo(
    () => new Date(viewYear, viewMonth + 1, 0).getDate(),
    [viewYear, viewMonth]
  );
  const firstDayIndex = useMemo(
    () => new Date(viewYear, viewMonth, 1).getDay(),
    [viewYear, viewMonth]
  );
  const emptyDays = useMemo(
    () =>
      Array.from(
        { length: firstDayIndex },
        (_, i) => `empty-${viewYear}-${viewMonth}-${i}`
      ),
    [firstDayIndex, viewYear, viewMonth]
  );

  const handlePrevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleDayClick = (d: number) => {
    const formattedMonth = String(viewMonth + 1).padStart(2, "0");
    const formattedDay = String(d).padStart(2, "0");
    onChange(`${viewYear}-${formattedMonth}-${formattedDay}`);
  };
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return (
    <div ref={containerRef}>
      <div className="month-head">
        <h2 aria-live="polite">
          {MONTH_NAMES[viewMonth]} {viewYear}
        </h2>
        <button
          aria-label="Previous month"
          disabled={
            new Date(viewYear, viewMonth, 1) <=
            new Date(today.getFullYear(), today.getMonth(), 1)
          }
          onClick={handlePrevMonth}
          type="button"
        >
          <ChevronLeft size={16} />
        </button>
        <button aria-label="Next month" onClick={handleNextMonth} type="button">
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="month-grid">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((w) => (
          <span key={w}>{w}</span>
        ))}
        {emptyDays.map((k) => (
          <span key={k} />
        ))}
        {Array.from({ length: daysInMonth }).map((_, i) => {
          const d = i + 1;
          const isSelected =
            viewYear === year && viewMonth === month && d === day;
          return (
            <button
              aria-current={
                new Date(viewYear, viewMonth, d).getTime() === today.getTime()
                  ? "date"
                  : undefined
              }
              aria-label={new Date(viewYear, viewMonth, d).toLocaleDateString(
                undefined,
                { dateStyle: "full" }
              )}
              aria-pressed={isSelected}
              data-day={d}
              disabled={new Date(viewYear, viewMonth, d) < today}
              key={`day-${d}`}
              onClick={() => handleDayClick(d)}
              onKeyDown={(event) => {
                const offsets: Record<string, number> = {
                  ArrowLeft: -1,
                  ArrowRight: 1,
                  ArrowUp: -7,
                  ArrowDown: 7,
                };
                const offset = offsets[event.key];
                if (offset) {
                  event.preventDefault();
                  containerRef.current
                    ?.querySelector<HTMLButtonElement>(
                      `[data-day="${d + offset}"]`
                    )
                    ?.focus();
                }
              }}
              type="button"
            >
              {d}
            </button>
          );
        })}
      </div>
      <div className="setup-shortcuts">
        {shortcuts.map((s) => {
          const isActive = value === s.value;
          return (
            <button
              aria-pressed={isActive}
              key={s.label}
              onClick={() => {
                onChange(s.value);
              }}
              type="button"
            >
              {s.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export interface CustomTimePickerProps {
  onChange: (val: string) => void;
  shortcuts: { label: string; value: string }[];
  value: string;
}

export function CustomTimePicker({
  value,
  onChange,
  shortcuts,
}: CustomTimePickerProps) {
  const hourRef = useRef<HTMLInputElement>(null);
  const minuteRef = useRef<HTMLInputElement>(null);

  const [hourFocused, setHourFocused] = useState(false);
  const [minuteFocused, setMinuteFocused] = useState(false);
  const [activeSegment, setActiveSegment] = useState<"hour" | "minute">("hour");

  const {
    hour: parsedHour,
    minute: parsedMinute,
    isPm: parsedIsPm,
  } = useMemo(() => parse24HourTime(value), [value]);

  const [hourInput, setHourInput] = useState(
    String(parsedHour).padStart(2, "0")
  );
  const [minuteInput, setMinuteInput] = useState(
    String(parsedMinute).padStart(2, "0")
  );

  useEffect(() => {
    if (!hourFocused) {
      setHourInput(String(parsedHour).padStart(2, "0"));
    }
  }, [parsedHour, hourFocused]);

  useEffect(() => {
    if (!minuteFocused) {
      setMinuteInput(String(parsedMinute).padStart(2, "0"));
    }
  }, [parsedMinute, minuteFocused]);

  const stateRef = useRef({
    hour: parsedHour,
    minute: parsedMinute,
    isPm: parsedIsPm,
  });
  stateRef.current = {
    hour: parsedHour,
    minute: parsedMinute,
    isPm: parsedIsPm,
  };

  const incrementHour = () => {
    const { hour, minute, isPm } = stateRef.current;
    const nextHour = hour === 12 ? 1 : hour + 1;
    onChange(formatTo24HourTime(nextHour, minute, isPm));
  };

  const decrementHour = () => {
    const { hour, minute, isPm } = stateRef.current;
    const nextHour = hour === 1 ? 12 : hour - 1;
    onChange(formatTo24HourTime(nextHour, minute, isPm));
  };

  const incrementMinute = () => {
    const { hour, minute, isPm } = stateRef.current;
    const nextMinute = minute === 59 ? 0 : minute + 1;
    onChange(formatTo24HourTime(hour, nextMinute, isPm));
  };

  const decrementMinute = () => {
    const { hour, minute, isPm } = stateRef.current;
    const nextMinute = minute === 0 ? 59 : minute - 1;
    onChange(formatTo24HourTime(hour, nextMinute, isPm));
  };

  const callbacksRef = useRef({
    incrementHour,
    decrementHour,
    incrementMinute,
    decrementMinute,
  });
  callbacksRef.current = {
    incrementHour,
    decrementHour,
    incrementMinute,
    decrementMinute,
  };

  useEffect(() => {
    const hrEl = hourRef.current;
    const minEl = minuteRef.current;

    function handleHourWheelEvent(e: WheelEvent) {
      e.preventDefault();
      if (e.deltaY < 0) {
        callbacksRef.current.incrementHour();
      } else {
        callbacksRef.current.decrementHour();
      }
    }

    function handleMinuteWheelEvent(e: WheelEvent) {
      e.preventDefault();
      if (e.deltaY < 0) {
        callbacksRef.current.incrementMinute();
      } else {
        callbacksRef.current.decrementMinute();
      }
    }

    if (hrEl) {
      hrEl.addEventListener("wheel", handleHourWheelEvent, { passive: false });
    }
    if (minEl) {
      minEl.addEventListener("wheel", handleMinuteWheelEvent, {
        passive: false,
      });
    }

    return () => {
      if (hrEl) {
        hrEl.removeEventListener("wheel", handleHourWheelEvent);
      }
      if (minEl) {
        minEl.removeEventListener("wheel", handleMinuteWheelEvent);
      }
    };
  }, []);

  const handleHourChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.replace(/\D/g, "");
    if (val.length === 0) {
      setHourInput("");
      return;
    }
    const num = Number.parseInt(val, 10);
    if (val === "0") {
      setHourInput("0");
      return;
    }
    if (num >= 1 && num <= 12) {
      setHourInput(val);
      onChange(formatTo24HourTime(num, parsedMinute, parsedIsPm));
      if (val.length === 2 || num >= 2) {
        minuteRef.current?.focus();
        minuteRef.current?.select();
      }
    } else if (num > 12) {
      const lastDigit = val.slice(-1);
      const lastNum = Number.parseInt(lastDigit, 10);
      setHourInput(lastDigit);
      onChange(formatTo24HourTime(lastNum, parsedMinute, parsedIsPm));
      minuteRef.current?.focus();
      minuteRef.current?.select();
    }
  };

  const handleMinuteChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.replace(/\D/g, "");
    if (val.length === 0) {
      setMinuteInput("");
      return;
    }
    const num = Number.parseInt(val, 10);
    if (num >= 0 && num <= 59) {
      setMinuteInput(val);
      onChange(formatTo24HourTime(parsedHour, num, parsedIsPm));
    } else if (num > 59) {
      const lastDigit = val.slice(-1);
      const lastNum = Number.parseInt(lastDigit, 10);
      setMinuteInput(lastDigit);
      onChange(formatTo24HourTime(parsedHour, lastNum, parsedIsPm));
    }
  };

  const handleHourBlur = () => {
    setHourFocused(false);
    if (hourInput) {
      const num = Number.parseInt(hourInput, 10);
      setHourInput(String(num).padStart(2, "0"));
    } else {
      setHourInput(String(parsedHour).padStart(2, "0"));
    }
  };

  const handleMinuteBlur = () => {
    setMinuteFocused(false);
    if (minuteInput) {
      const num = Number.parseInt(minuteInput, 10);
      setMinuteInput(String(num).padStart(2, "0"));
    } else {
      setMinuteInput(String(parsedMinute).padStart(2, "0"));
    }
  };

  const handleHourKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      incrementHour();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      decrementHour();
    }
  };

  const handleMinuteKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      incrementMinute();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      decrementMinute();
    } else if (e.key === "Backspace" && !minuteInput) {
      e.preventDefault();
      hourRef.current?.focus();
      hourRef.current?.select();
    }
  };

  const handleIncrementClick = () => {
    if (activeSegment === "hour") {
      incrementHour();
    } else {
      incrementMinute();
    }
  };

  const handleDecrementClick = () => {
    if (activeSegment === "hour") {
      decrementHour();
    } else {
      decrementMinute();
    }
  };

  return (
    <div className="setup-time">
      <div className="time-editor">
        <div className="digits">
          {" "}
          <input
            aria-label="Hour"
            className="time-digit"
            inputMode="numeric"
            maxLength={2}
            onBlur={handleHourBlur}
            onChange={handleHourChange}
            onFocus={(e) => {
              setHourFocused(true);
              setActiveSegment("hour");
              e.target.select();
            }}
            onKeyDown={handleHourKeyDown}
            pattern="[0-9]*"
            placeholder="12"
            ref={hourRef}
            type="text"
            value={hourInput}
          />
          <span className="select-none">:</span>
          <input
            aria-label="Minute"
            className="time-digit"
            inputMode="numeric"
            maxLength={2}
            onBlur={handleMinuteBlur}
            onChange={handleMinuteChange}
            onFocus={(e) => {
              setMinuteFocused(true);
              setActiveSegment("minute");
              e.target.select();
            }}
            onKeyDown={handleMinuteKeyDown}
            pattern="[0-9]*"
            placeholder="00"
            ref={minuteRef}
            type="text"
            value={minuteInput}
          />
        </div>

        <div className="flex flex-col text-fg-muted">
          <button
            aria-label="Increase time"
            className="flex h-4 w-4 items-center justify-center rounded transition-colors hover:bg-bg-emphasis hover:text-fg active:scale-90"
            onClick={handleIncrementClick}
            type="button"
          >
            ▲
          </button>
          <button
            aria-label="Decrease time"
            className="flex h-4 w-4 items-center justify-center rounded transition-colors hover:bg-bg-emphasis hover:text-fg active:scale-90"
            onClick={handleDecrementClick}
            type="button"
          >
            ▼
          </button>
        </div>
        <div className="period">
          <div className="flex">
            <button
              aria-pressed={!parsedIsPm}
              onClick={() => {
                onChange(formatTo24HourTime(parsedHour, parsedMinute, false));
                hourRef.current?.focus();
              }}
              type="button"
            >
              AM
            </button>
            <button
              aria-pressed={parsedIsPm}
              onClick={() => {
                onChange(formatTo24HourTime(parsedHour, parsedMinute, true));
                hourRef.current?.focus();
              }}
              type="button"
            >
              PM
            </button>
          </div>
        </div>
      </div>

      <div className="setup-shortcuts">
        {shortcuts.map((t) => {
          const isActive = value === t.value;
          return (
            <button
              aria-pressed={isActive}
              key={t.label}
              onClick={() => {
                onChange(t.value);
              }}
              type="button"
            >
              {t.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
