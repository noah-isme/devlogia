/**
 * Beta module release gates.
 *
 * Env-only and dependency-free so it can run in the proxy and in tests.
 * `BETA_MODULES` is a comma list of module names or "all". When it is unset
 * or empty, every module is enabled outside production and none in production.
 */

export const BETA_MODULES = [
  "workspaces",
  "marketplace",
  "federation",
  "extensions",
  "devportal",
] as const;

export type BetaModule = (typeof BETA_MODULES)[number];

type FlagEnv = Partial<Record<string, string | undefined>>;

export const BETA_MODULE_PATHS: Record<BetaModule, readonly string[]> = {
  workspaces: ["/admin/workspaces", "/api/workspaces", "/api/collab"],
  marketplace: ["/admin/marketplace", "/api/billing", "/api/webhooks/stripe"],
  federation: ["/admin/federation", "/api/federation"],
  extensions: [
    "/admin/ai",
    "/api/plugins",
    "/api/extensions",
    "/api/ai/extensions",
    "/api/ai/usage",
  ],
  devportal: ["/developers", "/api/devportal", "/internal", "/api/internal"],
};

const knownModules = new Set<string>(BETA_MODULES);

function isBetaModule(value: string): value is BetaModule {
  return knownModules.has(value);
}

export function parseBetaModules(
  value: string | null | undefined,
): Set<BetaModule> {
  const enabled = new Set<BetaModule>();
  if (!value) {
    return enabled;
  }

  for (const raw of value.split(",")) {
    const name = raw.trim().toLowerCase();
    if (name === "all") {
      return new Set(BETA_MODULES);
    }
    if (isBetaModule(name)) {
      enabled.add(name);
    }
  }

  return enabled;
}

export function isBetaModuleEnabled(
  betaModule: BetaModule,
  env: FlagEnv = process.env,
): boolean {
  const configured = env.BETA_MODULES;
  if (configured !== undefined && configured.trim() !== "") {
    return parseBetaModules(configured).has(betaModule);
  }
  return env.NODE_ENV !== "production";
}

export function resolveBetaModule(pathname: string): BetaModule | null {
  for (const betaModule of BETA_MODULES) {
    for (const prefix of BETA_MODULE_PATHS[betaModule]) {
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        return betaModule;
      }
    }
  }
  return null;
}

/** Hrefs of disabled beta modules, for hiding navigation links. */
export function getHiddenBetaHrefs(env: FlagEnv = process.env): string[] {
  return BETA_MODULES.filter(
    (betaModule) => !isBetaModuleEnabled(betaModule, env),
  )
    .flatMap((betaModule) => BETA_MODULE_PATHS[betaModule])
    .filter((path) => !path.startsWith("/api/"));
}
