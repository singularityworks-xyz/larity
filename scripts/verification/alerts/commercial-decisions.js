import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  decisionInstructions,
  emberDecision,
  geminiDecision,
} from "../../../packages/meeting-mode/src/analysis/live/decision-provider";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import {
  EMBER_MODEL,
  GEMINI_TIER4_MODEL,
} from "../../../packages/meeting-mode/src/env";
import { commercialCases, commercialRules } from "./commercial-profile.js";
import { scripts } from "./commercial-replay.js";
import { generalDecision, generalModel } from "./decision-general.js";
import { sparseDecision } from "./decision-sparse.js";
import { streamDecision } from "./decision-stream";
import { decisionMatches, replayDecision } from "./decisions.js";
import { emberUsd } from "./usage.js";

const policies = commercialRules.map((r) => ({ ...r, ruleType: "INTERNAL" }));
export const frozenCases = commercialCases.map((c, i) => {
  const [id, ...parts] = scripts[i];
  assert.equal(id, c.id);
  return { ...c, text: parts.join(" ") };
});
frozenCases.push({
  id: "reversal",
  text: frozenCases.find((c) => c.id === "refusal").text,
  prior: frozenCases[0].text,
  expected: [{ category: "self_contradiction", recipient: "speaker" }],
});
export const order = Array.from({ length: 5 }, (_, i) =>
  frozenCases.flatMap(({ id }) =>
    (i % 2 ? [true, false] : [false, true]).map((compact) => ({
      pair: i + 1,
      id,
      compact,
    }))
  )
).flat();
export function scoreDecision(item, result) {
  return (
    decisionMatches(item, result, policies) &&
    result.alerts.every(
      (a) => a.severity === (item.expected[0]?.critical ? "critical" : "high")
    )
  );
}

export function riskOrder(text) {
  try {
    return JSON.parse(text).risks.map((risk) => {
      const key = Object.keys(risk)[0];
      return key === "kind" || key === "comparison" ? key : "other";
    });
  } catch {
    return null;
  }
}

export function failureClass(error, aborted) {
  if (aborted) {
    return "aborted";
  }
  const status = error?.status;
  return Number.isSafeInteger(status) && status >= 400 && status <= 599
    ? `http_${status}`
    : "unknown";
}
function providerCall(replay) {
  if (replay === "general") {
    return generalDecision();
  }
  if (replay === "sparse") {
    return sparseDecision();
  }
  if (replay === "gemini") {
    return geminiDecision(true, true);
  }
  return replay === "streamed"
    ? streamDecision()
    : emberDecision(true, true, replay);
}
export function runner(replay) {
  const gemini = replay === "gemini";
  const call = providerCall(replay);
  let active;
  const analyzer = new LiveDecisionAnalyzer({
    provider: gemini ? "gemini" : "meta",
    timeoutMs: 3500,
    grouped: true,
    paired: true,
    invoke: async (prompt, signal, revision, clarity, handoff) => {
      const stats = active;
      stats.specialized ||= !!(revision || clarity || handoff);
      stats.calls++;
      // Gemini embeds the same instructions in the prompt. Compare only
      // the unmodified evidence sent in the user message on Meta.
      const prefix = gemini
        ? `${decisionInstructions(true, revision, clarity, handoff, true)}\n`
        : "";
      assert(prompt.startsWith(prefix));
      stats.digest = createHash("sha256")
        .update(prompt.slice(prefix.length))
        .digest("hex");
      const start = performance.now();
      try {
        const result = await call(prompt, signal, revision, clarity, handoff);
        if (result.stream) {
          stats.stream = result.stream;
        }
        stats.order = riskOrder(result.text);
        stats.input += result.promptTokens;
        stats.output += result.completionTokens;
        stats.completed++;
        return result;
      } catch (error) {
        stats.failure = failureClass(error, signal.aborted);
        throw error;
      } finally {
        stats.providerMs += Math.round(performance.now() - start);
      }
    },
  });
  return async (item) => {
    active = {
      calls: 0,
      completed: 0,
      providerMs: 0,
      input: 0,
      output: 0,
      specialized: false,
    };
    const cpu = process.cpuUsage();
    const start = performance.now();
    const result = await replayDecision(analyzer, item, policies);
    const ms = Math.round(performance.now() - start);
    const used = process.cpuUsage(cpu);
    const { calls, completed, input, output } = active;
    return {
      ...active,
      ms,
      cpuMs: Math.round((used.user + used.system) / 1000),
      failed: !!result.failed,
      passed: scoreDecision(item, result),
      alerts: result.alerts.length,
      usd:
        !gemini &&
        replay !== "general" &&
        calls === completed &&
        input &&
        output
          ? emberUsd(input, output)
          : null,
    };
  };
}
export function stopComparison(variant, trial, result) {
  if (["http_401", "http_403"].includes(result.failure)) {
    return true;
  }
  if (!trial.compact || trial.pair !== 1 || trial.id !== frozenCases[0].id) {
    return false;
  }
  if (variant === "general") {
    return (
      !(result.completed && result.input && result.output) || !!result.failed
    );
  }
  return ["sparse", "gemini"].includes(variant) && !result.completed;
}
if (import.meta.main) {
  assert(
    process.env.META_API_KEY &&
      process.env.LIVE_AI_PROVIDER === "meta" &&
      process.argv[2] === "--live"
  );
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const variants = new Map([
    ["--general", "general"],
    ["--sparse", "sparse"],
    ["--gemini", "gemini"],
    ["--streamed", "streamed"],
    ["--brief", "brief"],
    ["--category-first", "categoryFirst"],
  ]);
  const variant = variants.get(process.argv[3]) ?? "compact";
  assert(
    process.argv.length === 3 ||
      (process.argv.length === 4 && variant !== "compact")
  );
  if (variant === "gemini") {
    assert(
      process.env.GEMINI_API_KEY &&
        GEMINI_TIER4_MODEL === "gemini-3.5-flash-lite"
    );
  }
  const trialModel =
    { gemini: GEMINI_TIER4_MODEL, general: generalModel }[variant] ??
    EMBER_MODEL;
  const runners = [
    runner(false),
    runner(variant === "compact" ? true : variant),
  ];
  for (const trial of order) {
    const item = frozenCases.find((c) => c.id === trial.id);
    const result = await runners[Number(trial.compact)](item);
    const { compact, ...pair } = trial;
    console.log(
      JSON.stringify({
        revision,
        model: compact ? trialModel : EMBER_MODEL,
        ...pair,
        [variant]: compact,
        ...result,
      })
    );
    if (stopComparison(variant, trial, result)) {
      throw new Error(
        "Provider access or preflight failed. Incomplete comparison."
      );
    }
  }
}
