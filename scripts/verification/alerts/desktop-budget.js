// Commercial clips have at most one required issue. Input includes one
// observation for every expected viewer, even for a missed display.
function measuredViewer(row, decision, preparation) {
  return (
    ["late", "on_time"].includes(row.outcome) &&
    Number.isSafeInteger(row.displayMs) &&
    row.measured?.decisionMs === decision &&
    row.measured?.preparationMs === preparation &&
    row.displayMs >= decision + preparation
  );
}

function budget(caseId, viewers) {
  const { decisionMs, preparationMs } = viewers[0].measured ?? {};
  if (
    ![decisionMs, preparationMs].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) ||
    new Set(viewers.map((r) => r.recipient)).size !== viewers.length ||
    !viewers.every((r) => measuredViewer(r, decisionMs, preparationMs))
  ) {
    return { caseId, displayMs: null };
  }
  const displayMs = Math.max(...viewers.map((r) => r.displayMs));
  const other = displayMs - decisionMs;
  return {
    caseId,
    displayMs,
    decisionMs,
    preparationMs,
    decisionFor1500Ms: other <= 1500 ? 1500 - other : null,
    decisionForUnder2000Ms: other < 2000 ? 1999 - other : null,
    withoutPreparationMs: displayMs - preparationMs,
  };
}

export function desktopBudgets(recipients) {
  return Array.from(
    Map.groupBy(recipients, (row) => row.caseId),
    ([id, rows]) => budget(id, rows)
  );
}
