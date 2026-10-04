// Kept intentionally: src/proxy.ts still runs in Next's middleware pipeline, which loads this edge Sentry config.
import * as Sentry from "@sentry/nextjs";

import { createSentryOptions } from "./sentry.config";

Sentry.init({
  ...createSentryOptions("edge"),
});
