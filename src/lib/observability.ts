import { getRedisUrl, initRedis, reportRedisRequiredButMissing } from "@/lib/redis";
import { logger } from "@/lib/logger";

let initialized = false;

export function initObservability() {
  if (initialized) {
    return;
  }

  initialized = true;

  if (getRedisUrl()) {
    void initRedis().catch((error) => {
      logger.warn({ err: error }, "Failed to warm Redis connection");
    });
    return;
  }

  // Logs once per process when REDIS_REQUIRED/VERCEL_ENV=production but no URL is set.
  reportRedisRequiredButMissing();
}
