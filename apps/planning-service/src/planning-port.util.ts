export const DEFAULT_PLANNING_SERVICE_PORT = 3003;

type PlanningPortEnv = Record<string, string | undefined>;

/**
 * Resolves the HTTP port of the Planning Service.
 *
 * Priority:
 *   1. PLANNING_SERVICE_PORT (local, Docker Compose, CI)
 *   2. PORT (injected by Render and similar PaaS hosts)
 *   3. 3003 (default)
 *
 * Empty or whitespace-only values are treated as unset, so an empty
 * PLANNING_SERVICE_PORT does not hide the PORT provided by the host.
 */
export function resolvePlanningPort(env: PlanningPortEnv): number {
  const candidates: Array<[string, string | undefined]> = [
    ['PLANNING_SERVICE_PORT', env.PLANNING_SERVICE_PORT],
    ['PORT', env.PORT],
  ];

  for (const [name, raw] of candidates) {
    const value = raw?.trim();
    if (!value) {
      continue;
    }

    const port = Number(value);
    if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
      throw new Error(
        `Invalid ${name} "${value}": expected an integer between 1 and 65535`,
      );
    }
    return port;
  }

  return DEFAULT_PLANNING_SERVICE_PORT;
}
