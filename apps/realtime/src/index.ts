import { connectRedis } from "@larity/db/redis";
import {
  sessionManager,
  env as sttEnv,
  validateEnv as validateSttEnv,
} from "@larity/stt";
import { subscribeLocalEvents } from "@larity/stt/local-events";
import {
  startMeetingModeService,
  shutdown as stopMeetingModeService,
} from "meeting-mode";

if (!process.env.DEEPGRAM_API_KEY && sttEnv.DEEPGRAM_API_KEY) {
  process.env.DEEPGRAM_API_KEY = sttEnv.DEEPGRAM_API_KEY;
}

if (!process.env.REDIS_URL && sttEnv.REDIS_URL) {
  process.env.REDIS_URL = sttEnv.REDIS_URL;
}

import { startRecovery, transcriptLease } from "./audio/registry";
import { env } from "./env";
import {
  handleBroadcastSessionChannel,
  publishGroupedAlert,
} from "./events/redis/meeting-forwarding";
import { handleSttChannel } from "./events/redis/stt-forwarding";
import { startSubscriber, stopSubscriber } from "./events/redis/subscriber";
import { rootLogger } from "./logger";
import { startServer, stopServer } from "./server";

// biome-ignore lint/suspicious/noExplicitAny: complex Elysia type
let appInstance: any | null = null;
let unsubscribeStt: (() => void) | undefined;
let stopRecovery: (() => Promise<void>) | undefined;

async function main(): Promise<void> {
  rootLogger.info("Starting realtime plane...");
  rootLogger.info({ port: env.PORT }, "Port configured");

  try {
    validateSttEnv();
  } catch (error) {
    rootLogger.fatal(
      { err: error },
      "FATAL: STT environment validation failed"
    );
    process.exit(1);
  }

  rootLogger.info("Connecting to Redis...");
  const redisConnected = await connectRedis();

  if (!redisConnected) {
    rootLogger.fatal("FATAL: Could not connect to Redis");
    process.exit(1);
  }
  rootLogger.info("Redis connected");

  try {
    await startSubscriber();
    rootLogger.info("Redis subscriber started");
  } catch (error) {
    rootLogger.fatal({ err: error }, "FATAL: Failed to start Redis subscriber");
    process.exit(1);
  }

  startMeetingModeService(transcriptLease, publishGroupedAlert);
  unsubscribeStt = subscribeLocalEvents((channel, message) => {
    if (channel.startsWith("meeting.stt.")) {
      handleSttChannel(channel, message);
    } else if (channel.startsWith("meeting.speaker.")) {
      handleBroadcastSessionChannel(channel, message);
    }
  });

  try {
    appInstance = await startServer();
    stopRecovery = startRecovery();
    rootLogger.info("Realtime plane is ready");
  } catch (error) {
    rootLogger.fatal({ err: error }, "FATAL: Failed to start WebSocket server");
    process.exit(1);
  }
}

async function shutdown(signal: string): Promise<void> {
  rootLogger.info({ signal }, "Received signal, shutting down...");

  if (appInstance) {
    stopServer(appInstance);
    appInstance = null;
  }

  try {
    await stopSubscriber();
  } catch (error) {
    rootLogger.error({ err: error }, "Error while stopping Redis subscriber");
  }

  if (stopRecovery) {
    try {
      await stopRecovery();
    } catch (error) {
      rootLogger.error({ err: error }, "Error while stopping recovery");
    }
    stopRecovery = undefined;
  }

  try {
    await sessionManager.closeAll();
  } catch (error) {
    rootLogger.error({ err: error }, "Error while closing Deepgram sessions");
  }

  unsubscribeStt?.();
  unsubscribeStt = undefined;
  try {
    await stopMeetingModeService(signal);
  } catch (error) {
    rootLogger.error({ err: error }, "Error while stopping meeting mode");
  }

  rootLogger.info("Shutdown complete");
  process.exit(0);
}

process.on("SIGTERM", () => {
  shutdown("SIGTERM").catch((error) => {
    rootLogger.error({ error }, "SIGTERM shutdown failed");
    process.exit(1);
  });
});
process.on("SIGINT", () => {
  shutdown("SIGINT").catch((error) => {
    rootLogger.error({ error }, "SIGINT shutdown failed");
    process.exit(1);
  });
});

process.on("uncaughtException", (error) => {
  rootLogger.fatal({ error }, "FATAL: Uncaught exception");
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  rootLogger.fatal({ reason }, "FATAL: Unhandled rejection");
  process.exit(1);
});

main().catch((error) => {
  rootLogger.fatal({ error }, "FATAL: Startup failed");
  process.exit(1);
});
