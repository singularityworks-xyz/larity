export interface ClaimSpan {
  end: number;
  index: number;
  start: number;
  text: string;
}

// Assign addresses inside an already-final transcript. These are never STT
// endpoints: the model receives all clauses in order, including negations.
const boundary =
  /(?:[.!?;।](?=\s)|\s+(?=(?:and|also|plus|but|aur|lekin)\s)|,\s+(?=(?:I|we|give|offer|ship|publish|deliver)\b))/giu;

export function claimSpans(text: string): ClaimSpan[] {
  const spans: ClaimSpan[] = [];
  let cursor = 0;
  const append = (end: number) => {
    const raw = text.slice(cursor, end);
    const part = raw.trim();
    if (part) {
      const start = cursor + raw.indexOf(part);
      spans.push({
        start,
        end: start + part.length,
        index: spans.length,
        text: part,
      });
    }
    cursor = end;
  };
  for (const match of text.matchAll(boundary)) {
    append(match.index + match[0].length);
  }
  append(text.length);
  return spans;
}
