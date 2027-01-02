import { describe, expect, test } from "bun:test";
import {
  clientQuerySchema,
  clientTaskInput,
  createClientRequest,
} from "./client.validator";

describe("client workspace contracts", () => {
  test("accepts name-only creation and preserves older explicit slugs", () => {
    expect(createClientRequest.parse({ name: "大阪 Studio" }).name).toBe(
      "大阪 Studio"
    );
    expect(
      createClientRequest.parse({ name: "Calm Studio", slug: "calm-studio" })
        .slug
    ).toBe("calm-studio");
  });

  test("validates initial contacts and policies before creation", () => {
    expect(
      createClientRequest.safeParse({
        name: "Northwind",
        members: [{ name: "Maya", email: "not-an-email" }],
      }).success
    ).toBe(false);
    expect(
      createClientRequest.safeParse({
        name: "Northwind",
        policies: [
          {
            name: "Confirm dates",
            description: "Ask the owner first.",
            ruleType: "CUSTOM",
          },
        ],
      }).success
    ).toBe(true);
  });

  test("bounds directory requests and validates task edits", () => {
    expect(
      clientQuerySchema.parse({
        search: " Maya ",
        offset: "50",
        limit: "25",
        pinned: "yes",
      })
    ).toMatchObject({ search: "Maya", offset: 50, limit: 25, pinned: "yes" });
    expect(clientQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(clientTaskInput.safeParse({ title: "   " }).success).toBe(false);
  });
});
