import { env, validateEnv } from "./env";
import { preMeetingBriefSchedule } from "./features/meetings/briefs/brief-schedule";
import { rootLogger } from "./logger";
import { app } from "./server";

validateEnv();

const PORT = env.PORT ?? "3000";

app.use(preMeetingBriefSchedule).listen(PORT);

rootLogger.info({ port: PORT }, "Control plane running");
