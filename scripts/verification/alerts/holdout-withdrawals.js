import assert from "node:assert/strict";
import { personalCategory } from "@larity/contracts/alerts";
import { issueKey } from "./score.js";

const address = ({ id, recipient }) => JSON.stringify([id, recipient]);
const target = (risk) =>
  address({ id: risk.replacesId, recipient: risk.recipient });
function replacements(room) {
  return room.samples.flatMap((s) =>
    s.expected.filter((e) => e.replacesId !== undefined)
  );
}
function nonblank(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// A runtime ID can be reassigned to a different claim while leaving all
// display counts intact. Freeze its original meaning for each viewer.
export function requireWithdrawalTargets(room) {
  const targets = new Map();
  const viewers = new Map();
  for (const sample of room.samples) {
    for (const risk of sample.expected) {
      if (risk.alertId === undefined) {
        continue;
      }
      const key = issueKey(risk);
      const prior = targets.get(risk.alertId);
      assert(
        nonblank(risk.alertId) && (!prior || prior === key),
        "Ambiguous withdrawal target"
      );
      targets.set(risk.alertId, key);
      viewers.set(
        address({ id: risk.alertId, recipient: risk.recipient }),
        risk
      );
    }
  }
  for (const sample of room.samples) {
    for (const edit of sample.expectedWithdrawals ?? []) {
      assert(viewers.has(address(edit)), "Missing reviewed withdrawal target");
    }
  }
  return viewers;
}

function sameVoice(a, b) {
  return a?.speakerId === b.speakerId && a?.channel === b.channel;
}

function freezeVoices(room, targets) {
  const voices = new Map();
  for (const sample of room.samples) {
    for (const edit of sample.expectedWithdrawals ?? []) {
      const original = targets.get(address(edit));
      assert(
        room.speakers.includes(edit.speakerId) &&
          [0, 1].includes(edit.channel) &&
          sameVoice(original, edit),
        "Unverified correction source"
      );
      for (const event of [original, edit]) {
        const prior = voices.get(event.turnId);
        assert(
          !prior || sameVoice(prior, event),
          "Conflicting correction source"
        );
        voices.set(event.turnId, event);
      }
    }
  }
}

// The correcting turn can be in a later sample. One correction and speech
// timestamp must account for every viewer of the original display.
export function freezeCorrections(room, viewers) {
  freezeVoices(room, requireWithdrawalTargets(room));
  const edits = new Map();
  const labels = new Set();
  for (const sample of room.samples) {
    for (const e of sample.expectedWithdrawals ?? []) {
      assert(viewers.has(e.recipient), "Invalid withdrawal recipient");
      assert(
        nonblank(e.id) && nonblank(e.turnId),
        "Missing withdrawal address"
      );
      assert(
        Number.isFinite(e.speechEndMs) &&
          e.speechEndMs >= 0 &&
          e.speechEndMs <= room.durationMs,
        "Invalid correction time"
      );
      assert(!labels.has(address(e)), "Repeated withdrawal label");
      labels.add(address(e));
      const prior = edits.get(e.id);
      assert(
        !prior ||
          (prior.turnId === e.turnId && prior.speechEndMs === e.speechEndMs),
        "Conflicting correction source"
      );
      edits.set(e.id, e);
    }
  }
  for (const risk of replacements(room)) {
    const edit = edits.get(risk.replacesId);
    assert(
      labels.has(target(risk)) &&
        edit?.turnId === risk.turnId &&
        sameVoice(edit, risk) &&
        edit.speechEndMs === risk.speechEndMs,
      "Replacement target differs from the correction"
    );
  }
}

const viewerIssueKey = (r) => JSON.stringify([issueKey(r), r.recipient]);

function priorDisplays(room) {
  const displays = new Map();
  for (const sample of room.samples) {
    const labels = new Map(sample.expected.map((r) => [viewerIssueKey(r), r]));
    for (const r of sample.renders) {
      const key = address(r);
      // A duplicate display cannot justify choosing a convenient timestamp.
      displays.set(
        key,
        displays.has(key)
          ? null
          : { render: r, label: labels.get(viewerIssueKey(r)) }
      );
    }
  }
  return displays;
}

// Use observed turn boundaries independently of the reviewer's cue.
// Each canonical turn must have the same end across all viewer records.
function observedSources() {
  const ends = new Map();
  return (label, event, at) => {
    const end = event.turnEndMs;
    if (
      !(sameVoice(label, event) && Number.isFinite(end)) ||
      end < label.speechEndMs ||
      !(end <= at + 1)
    ) {
      return false;
    }
    if (!ends.has(event.turnId)) {
      ends.set(event.turnId, end);
    }
    return ends.get(event.turnId) === end;
  };
}

function validSource(prior, edit, room, observed) {
  if (!prior?.label) {
    return false;
  }
  const { label, render } = prior;
  return (
    observed(label, render, render.renderedMs) &&
    label.alertId === render.id &&
    render.session === room.session &&
    render.category !== "information_risk" &&
    render.turnId !== edit.turnId &&
    label.speechEndMs < edit.speechEndMs &&
    render.renderedMs >= label.speechEndMs &&
    render.renderedMs <= edit.speechEndMs
  );
}

export function invalidCorrections(room, viewers) {
  const displays = priorDisplays(room);
  const observed = observedSources();
  const expected = room.samples.flatMap((s) => s.expectedWithdrawals ?? []);
  const labeled = new Set(expected.map(address));
  const invalid = new Set();
  for (const edit of expected) {
    const prior = displays.get(address(edit));
    if (!validSource(prior, edit, room, observed)) {
      invalid.add(address(edit));
      continue;
    }
    if (!personalCategory(prior.render.category)) {
      for (const recipient of viewers) {
        const key = address({ id: edit.id, recipient });
        if (!labeled.has(key)) {
          invalid.add(key);
        }
      }
    }
  }
  for (const sample of room.samples) {
    checkReplacements(sample, displays, invalid, observed);
  }
  checkRemovalTimes(room, invalid, observed);
  return invalid.size;
}

function checkRemovalTimes(room, invalid, observed) {
  // Score missing and unexpected tuples separately in the shared scorer.
  for (const sample of room.samples) {
    const targets = new Map(
      (sample.expectedWithdrawals ?? []).map((e) => [address(e), e])
    );
    for (const removal of sample.withdrawals) {
      const edit = targets.get(address(removal));
      if (!edit || edit.turnId !== removal.turnId) {
        continue;
      }
      const at = removal.withdrawnMs;
      if (
        !(Number.isFinite(at) && observed(edit, removal, at)) ||
        at < edit.speechEndMs ||
        at > room.durationMs
      ) {
        invalid.add(address(edit));
      }
    }
  }
}

function checkReplacements(sample, displays, invalid, observed) {
  const expected = new Map(
    sample.expected
      .filter((r) => r.replacesId !== undefined)
      .map((r) => [viewerIssueKey(r), r])
  );
  for (const render of sample.renders) {
    if (render.replacesId === undefined) {
      continue;
    }
    const key = viewerIssueKey(render);
    const risk = expected.get(key);
    const prior = displays.get(target(render));
    if (
      !(prior && risk && observed(risk, render, render.renderedMs)) ||
      personalCategory(prior.render.category) !==
        personalCategory(render.category) ||
      render.renderedMs < risk.speechEndMs ||
      render.session !== sample.session
    ) {
      invalid.add(target(render));
    }
    expected.delete(key);
  }
  for (const missing of expected.values()) {
    invalid.add(target(missing));
  }
}
