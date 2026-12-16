// Extraction omits optional fields or returns null for the same empty value.
function stableKey(item: object) {
  return JSON.stringify(
    Object.entries(item)
      .filter(([, value]) => value != null && value !== "")
      .sort(([a], [b]) => a.localeCompare(b))
  );
}
export function deduplicateItems<T extends object>(items: T[]): T[] {
  return [...new Map(items.map((item) => [stableKey(item), item])).values()];
}
