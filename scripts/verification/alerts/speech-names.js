import assert from "node:assert/strict";
import { remoteIndex } from "@larity/contracts/speakers";

// Approved replay fixtures only. Simulate the host accepting one prompt
// per expected introduction. All observations are graded independently.
export function trackNames({ roster, expected, viewers, confirm }) {
  assert(expected.length > 0 && new Set(expected).size === expected.length);
  assert(viewers.get("speaker") && viewers.size >= 2);
  const people = expected.map((name) => {
    const matches = roster.filter((member) => member.name === name);
    assert.equal(matches.length, 1, "Expected a unique test contact");
    return {
      member: matches[0],
      index: null,
      guesses: new Set(),
      accepted: false,
      requested: false,
    };
  });
  const history = new Map([...viewers.keys()].map((v) => [v, new Map()]));
  const pending = [];
  let unexpected = 0;
  function suggest(payload, viewer, session) {
    const index = remoteIndex(payload?.deepgramIndex ?? "");
    const person = people.find(
      (p) =>
        p.member.id === payload?.clientMemberId &&
        p.member.name === payload?.name
    );
    if (
      !person ||
      payload.sessionId !== session ||
      index === null ||
      person.guesses.has(viewer) ||
      (person.index !== null && person.index !== index) ||
      people.some((p) => p !== person && p.index === index)
    ) {
      unexpected++;
      return;
    }
    person.guesses.add(viewer);
    person.index = index;
    if (viewer === "speaker" && !person.requested) {
      person.requested = true;
      pending.push(
        confirm(
          session,
          String(index),
          person.member.id,
          viewers.get(viewer)
        ).then(
          () => {
            person.accepted = true;
          },
          () => {
            unexpected++;
          }
        )
      );
    }
  }
  function record(d, viewer, session) {
    if (d.type === "SPEAKER_IDENTITY_GUESSED") {
      suggest(d.payload, viewer, session);
      return;
    }
    if (!(d.utteranceId && d.speaker)) {
      return;
    }
    const turns = history.get(viewer);
    if (d.sessionId !== session || !turns) {
      unexpected++;
      return;
    }
    const prior = turns.get(d.utteranceId);
    const { name, confidence, speakerId } = d.speaker;
    const index = remoteIndex(speakerId);
    if (
      confidence > 0 &&
      !people.some(
        (p) => p.requested && p.index === index && p.member.name === name
      )
    ) {
      unexpected++;
    }
    turns.set(d.utteranceId, {
      index,
      name,
      confidence,
      withheld:
        d.speaker.nameDisputed === true &&
        confidence === 0 &&
        name === "Unknown speaker",
      initiallyUnknown: prior ? prior.initiallyUnknown : confidence === 0,
    });
  }
  function score({ mappings, screens }) {
    const observations = people.map(({ member, index, guesses, accepted }) => {
      const entry = mappings.get(index);
      const channels = [...history].map(([viewer, turns]) => {
        const group = [...turns.values()].filter(
          (t) => index !== null && t.index === index
        );
        const correct = group.filter(
          (t) => t.name === member.name && t.confidence === 1
        );
        const withheld = group.filter((t) => t.withheld).length;
        const screen = screens.find(
          (panel) => panel.viewer === viewers.get(viewer)
        );
        return {
          viewer,
          suggestions: Number(guesses.has(viewer)),
          corrected: correct.filter((t) => t.initiallyUnknown).length,
          subsequent: correct.filter((t) => !t.initiallyUnknown).length,
          withheld,
          stale: group.length - correct.length - withheld,
          rendered: screen?.speakers.includes(member.name) ?? false,
        };
      });
      return {
        index,
        accepted,
        persisted:
          entry?.clientMemberId === member.id &&
          entry.speaker.name === member.name,
        channels,
      };
    });
    const deliveryPassed =
      unexpected === 0 &&
      mappings.size === people.length &&
      observations.every(
        (o) =>
          o.accepted &&
          o.persisted &&
          o.channels.every(
            (c) =>
              c.suggestions === 1 &&
              c.corrected > 0 &&
              c.subsequent > 0 &&
              !c.stale &&
              c.rendered
          )
      );
    return { deliveryPassed, unexpected, observations };
  }
  function namedIndex(speaker) {
    const index = remoteIndex(speaker.speakerId);
    return index !== null &&
      speaker.confidence === 1 &&
      !speaker.nameDisputed &&
      people.some(
        (person) =>
          person.accepted &&
          person.index === index &&
          person.member.name === speaker.name
      )
      ? index
      : null;
  }
  return { namedIndex, record, score, settled: () => Promise.all(pending) };
}
