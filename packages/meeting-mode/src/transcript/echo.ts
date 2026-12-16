const whitespace = /\s+/gu;
const trailing = /[.!?।,，]+$/u;
function spoken(text: string) {
  return text
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(whitespace, " ")
    .replace(trailing, "");
}

// Compare speech intervals, never delivery timestamps. Keep numbers, currency,
// negations and non-Latin combining marks intact.
export function isEcho(
  a: { text: string; timestamp: number; duration: number },
  b: { text: string; timestamp: number; duration: number }
) {
  const overlap =
    Math.min(a.timestamp + a.duration, b.timestamp + b.duration) -
    Math.max(a.timestamp, b.timestamp);
  if (overlap <= 0 || overlap < Math.min(a.duration, b.duration) / 2) {
    return false;
  }
  const text = spoken(a.text);
  return !!text && text === spoken(b.text);
}
