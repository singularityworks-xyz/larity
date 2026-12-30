const pad = (n: number) => String(n).padStart(2, "0");
export function localDate(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function nextHour(now: Date) {
  const next = new Date(now);
  next.setHours(next.getHours() + 1, 0, 0, 0);
  return { date: localDate(next), time: `${pad(next.getHours())}:00` };
}
export function localToIso(value: string) {
  const d = new Date(value);
  if (`${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}` !== value) {
    throw new Error(
      "Choose a valid local time. This time may be skipped by daylight saving."
    );
  }
  return d.toISOString();
}
