import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import fixtures from "./fixtures.json" with { type: "json" };
import { score } from "./score.js";

const productionAction = /:latest|compose\.deploy/;
const traces = () =>
  fixtures.map(([, category], id) => ({
    id,
    speechEndMs: 100,
    alerts:
      category === "none"
        ? []
        : [{ category, recipient: "host", renderedMs: 900 }],
    charges: [1, 2],
  }));
test("each launch language has four high-impact cases and a negative control", () => {
  for (const language of ["en", "hi", "hinglish"]) {
    expect(
      fixtures
        .filter(([code]) => code === language)
        .map(([, category]) => category)
        .sort()
    ).toEqual(["commitment", "contradiction", "none", "policy", "risk"]);
  }
  expect(score(traces())).toEqual({
    precision: 1,
    timelyRecall: 1,
    wrongRecipient: 0,
    falseAlerts: 0,
    p50: 800,
    p95: 800,
    cost: 45,
  });
});
test("missed renders, late alerts, duplicate alerts and wrong recipients stay visible", () => {
  const data = traces();
  data[0].alerts = [];
  data[1].alerts[0].renderedMs = 1700;
  data[2].alerts[0].recipient = "outsider";
  data[3].alerts.push(data[3].alerts[0]);
  expect(score(data)).toMatchObject({
    precision: 10 / 12,
    timelyRecall: 9 / 12,
    wrongRecipient: 1,
    falseAlerts: 2,
    p95: 1600,
  });
  expect(() => score(data.slice(1))).toThrow("incomplete");
  expect(() => score([...data, data[0]])).toThrow("duplicate");
});
test("automatic builds cannot publish the production tag or deploy", () => {
  const { jobs } = parse(readFileSync(".github/workflows/images.yml", "utf8"));
  const { "deploy-dokploy": promotion, ...automatic } = jobs;
  expect(promotion.if).toBe(
    "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.promote"
  );
  expect(promotion.needs.sort()).toEqual(["scan", "smoke-test"]);
  expect(JSON.stringify(automatic)).not.toMatch(productionAction);
});

test("out-of-order acknowledgements count the earliest valid render", () => {
  const data = traces();
  data[0].alerts.unshift({ ...data[0].alerts[0], renderedMs: 2600 });
  const result = score(data);
  data[0].alerts.reverse();
  expect(result).toEqual(score(data));
  expect(result.timelyRecall).toBe(1);
});
