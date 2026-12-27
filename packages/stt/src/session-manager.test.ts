import { beforeEach, describe, expect, mock, test } from "bun:test";
import { SessionManager } from "./session-manager";

describe("SessionManager.connectSession", () => {
  beforeEach(() => {
    mock.restore();
  });

  test("eagerly dials the session connection when supported", () => {
    const preconnect = mock(() => undefined);
    const sendAudio = mock(() => undefined);
    const manager = new SessionManager(() => ({
      close: () => undefined,
      preconnect,
      sendAudio,
      setAudioStreamStart: () => undefined,
    }));

    expect(manager.createSession("s1")).toBe(true);
    expect(preconnect).not.toHaveBeenCalled();
    manager.connectSession("s1");
    expect(preconnect).toHaveBeenCalledTimes(1);
    manager.sendAudio("s1", Buffer.alloc(1024));
    expect(sendAudio).toHaveBeenCalledTimes(1);
  });

  test("missing sessions and legacy connections are no-ops", () => {
    const manager = new SessionManager(() => ({
      close: () => undefined,
      sendAudio: () => undefined,
      setAudioStreamStart: () => undefined,
    }));

    expect(() => manager.connectSession("nope")).not.toThrow();
    expect(manager.createSession("s1")).toBe(true);
    expect(() => manager.connectSession("s1")).not.toThrow();
  });
});

test("shutdown waits for the last channel delivery", async () => {
  const final = Promise.withResolvers<void>();
  const manager = new SessionManager(() => ({
    close: () => final.promise,
    sendAudio: () => undefined,
    setAudioStreamStart: () => undefined,
  }));
  manager.createSession("closing");
  let complete = false;
  const stopping = manager.closeAll().then(() => {
    complete = true;
  });
  await Promise.resolve();
  expect(complete).toBe(false);
  expect(manager.hasSession("closing")).toBe(false);
  final.resolve();
  await stopping;
  expect(complete).toBe(true);
});

test("a storage replay cannot relay the same samples twice to an existing recognizer", () => {
  const sendAudio = mock(() => undefined);
  const manager = new SessionManager(() => ({
    sendAudio,
    close: () => undefined,
    setAudioStreamStart: () => undefined,
  }));
  manager.createSession("s");
  manager.sendAudio("s", Buffer.from([0, 1]), 12);
  manager.sendAudio("s", Buffer.from([1, 1]), 12);
  manager.sendAudio("s", Buffer.from([0, 1]), 12);
  expect(sendAudio).toHaveBeenCalledTimes(2);
});
