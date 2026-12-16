import { afterAll, describe, expect, mock, test } from "bun:test";
import { Elysia } from "elysia";

const queries: unknown[] = [];
mock.module("@larity/db/client", () => ({
  prisma: {
    meetingRuntime: {
      findFirst: (query: unknown) => {
        queries.push(query);
        return Promise.resolve(null);
      },
    },
  },
}));

import type { Segment } from "@larity/infra/recording";
import {
  addAdminRoutes,
  findSealedRecording,
  recordingResponse,
} from "./admin";

afterAll(() => mock.restore());

const segments: Segment[] = [
  { channel: 0, offsetSamples: 0n, lengthSamples: 2, objectKey: "left" },
  { channel: 0, offsetSamples: 2n, lengthSamples: 1, objectKey: null },
  { channel: 0, offsetSamples: 3n, lengthSamples: 1, objectKey: "tail" },
  { channel: 1, offsetSamples: 0n, lengthSamples: 2, objectKey: "right" },
];
const objects: Record<string, Buffer> = {
  left: Buffer.from([1, 0, 2, 0]),
  tail: Buffer.from([3, 0]),
  right: Buffer.from([4, 0, 5, 0]),
};
const RANGE_PATTERN = /^bytes=(\d+)-(\d+)$/;
function fakeClient() {
  return {
    send: (command: { input: { Key: string; Range: string } }) => {
      const match = RANGE_PATTERN.exec(command.input.Range);
      if (!match) {
        throw new Error("missing range");
      }
      const source = objects[command.input.Key];
      if (!source) {
        throw new Error("missing object");
      }
      const body = source.subarray(Number(match[1]), Number(match[2]) + 1);
      return Promise.resolve({
        Body: (function* () {
          yield body;
        })(),
      });
    },
  };
}

describe("sealed audio download", () => {
  test("queries by session, org, and sealed states", async () => {
    await findSealedRecording("s", "org");
    expect(queries.at(-1)).toMatchObject({
      where: {
        sessionId: "s",
        meeting: { client: { orgId: "org" } },
        state: { in: ["SEALED", "PROCESSING", "READY", "PARTIAL", "FAILED"] },
      },
    });
  });
  test("streams stereo with silence for gaps and a shorter channel", async () => {
    const response = recordingResponse(
      { manifest: { version: 1, finalSamples: [4, 2] }, segments },
      fakeClient() as never,
      "bucket",
      "s",
      "stereo"
    );
    if (!response) {
      throw new Error("missing response");
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.readUInt16LE(22)).toBe(2);
    expect(bytes.readUInt32LE(40)).toBe(16);
    expect([...bytes.subarray(44)]).toEqual([
      1, 0, 4, 0, 2, 0, 5, 0, 0, 0, 0, 0, 3, 0, 0, 0,
    ]);
  });
  test("streams mono and rejects incomplete manifests", async () => {
    const manifest = { version: 1, finalSamples: [4, 2] };
    const response = recordingResponse(
      { manifest, segments },
      fakeClient() as never,
      "bucket",
      "s",
      "0"
    );
    if (!response) {
      throw new Error("missing response");
    }
    expect([...Buffer.from(await response.arrayBuffer()).subarray(44)]).toEqual(
      [1, 0, 2, 0, 0, 0, 3, 0]
    );
    expect(() =>
      recordingResponse(
        { manifest, segments: segments.slice(1) },
        fakeClient() as never,
        "bucket",
        "s",
        "0"
      )
    ).toThrow();
  });
  test("bounds each object range for long segments", async () => {
    const ranges: string[] = [];
    const client = {
      send: (command: { input: { Range: string } }) => {
        ranges.push(command.input.Range);
        const match = RANGE_PATTERN.exec(command.input.Range);
        if (!match) {
          throw new Error("missing range");
        }
        const length = Number(match[2]) - Number(match[1]) + 1;
        return Promise.resolve({ Body: [Buffer.alloc(length)] });
      },
    };
    const response = recordingResponse(
      {
        manifest: { version: 1, finalSamples: [20_000, 0] },
        segments: [
          {
            channel: 0,
            offsetSamples: 0n,
            lengthSamples: 20_000,
            objectKey: "long",
          },
        ],
      },
      client as never,
      "bucket",
      "s",
      "0"
    );
    if (!response) {
      throw new Error("missing response");
    }
    expect((await response.arrayBuffer()).byteLength).toBe(40_044);
    expect(ranges).toEqual([
      "bytes=0-16383",
      "bytes=16384-32767",
      "bytes=32768-39999",
    ]);
  });
  test("rejects unauthorized audio before looking up the session", async () => {
    const original = process.env.ADMIN_API_KEY;
    process.env.ADMIN_API_KEY = "secret";
    const count = queries.length;
    try {
      const app = new Elysia();
      addAdminRoutes(app);
      const response = await app.handle(
        new Request("http://localhost/admin/sessions/org/s/audio.wav")
      );
      expect(response.status).toBe(401);
      expect(queries).toHaveLength(count);
    } finally {
      if (original === undefined) {
        delete process.env.ADMIN_API_KEY;
      } else {
        process.env.ADMIN_API_KEY = original;
      }
    }
  });
});
