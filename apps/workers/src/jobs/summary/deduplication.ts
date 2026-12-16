// Overlapping transcript windows may extract the same record. Compare the
// complete payload so dates, assignees and contradictory wording survive.
export function deduplicateItems<T>(items: T[]): T[] {
  return [
    ...new Map(items.map((item) => [JSON.stringify(item), item])).values(),
  ];
}
