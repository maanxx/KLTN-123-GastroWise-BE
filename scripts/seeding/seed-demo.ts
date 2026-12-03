import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';
import { MongoClient } from 'mongodb';
import { executeDemoSeeding } from '../../libs/shared/src/seeding/demo-seeder';
import { redactSensitiveString } from '../../libs/shared/src/migrations/migration.types';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export type SeedTargetEnv = 'local' | 'atlas';

export interface ParsedSeedCliArgs {
  env: SeedTargetEnv;
  mode: 'dry-run' | 'apply';
  confirmAtlas: boolean;
  reportOutPath?: string;
}

export interface ResolvedSeedTargetConfig {
  env: SeedTargetEnv;
  coreUri: string;
  planningUri: string;
  coreUriRedacted: string;
  planningUriRedacted: string;
  coreDbName: string;
  planningDbName: string;
}

const APPROVED_LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  'mongo-test',
  'gastrowise-mongo-test',
]);

const FORBIDDEN_DB_NAMES = new Set([
  'gastrowise',
  'gastro_core',
  'gastro_planning',
  'admin',
  'local',
  'config',
  'test',
]);

function extractHost(uri: string): string {
  const afterScheme = uri.includes('://') ? uri.split('://', 2)[1] : uri;
  const authority = afterScheme.split('/')[0];
  const hostSection = authority.includes('@')
    ? authority.split('@').pop() || ''
    : authority;
  return hostSection.split(',')[0].split(':')[0].trim().toLowerCase();
}

export function parseSeedCliArgs(argv: readonly string[]): ParsedSeedCliArgs {
  let env: SeedTargetEnv = 'local';
  let mode: 'dry-run' | 'apply' = 'dry-run';
  let confirmAtlas = false;
  let reportOutPath: string | undefined;

  for (const arg of argv) {
    if (arg.startsWith('--env=')) {
      const val = arg.slice('--env='.length).trim().toLowerCase();
      if (val !== 'local' && val !== 'atlas') {
        throw new Error(`Invalid --env="${val}". Expected "local" or "atlas".`);
      }
      env = val;
    } else if (arg === '--apply') {
      mode = 'apply';
    } else if (arg === '--dry-run') {
      mode = 'dry-run';
    } else if (arg === '--confirm-atlas') {
      confirmAtlas = true;
    } else if (arg.startsWith('--report-out=')) {
      reportOutPath = arg.slice('--report-out='.length).trim();
    }
  }

  return { env, mode, confirmAtlas, reportOutPath };
}

export function resolveSeedTargetConfig(
  args: ParsedSeedCliArgs,
  envVars: Record<string, string | undefined>,
): ResolvedSeedTargetConfig {
  if (args.env === 'local') {
    const coreUri = (envVars.MONGODB_URI_CORE || '').trim();
    const planningUri = (envVars.MONGODB_URI_PLANNING || '').trim();
    const coreDbName = (envVars.CORE_DB_NAME || 'gastro_core_test').trim();
    const planningDbName = (
      envVars.PLANNING_DB_NAME || 'gastro_planning_test'
    ).trim();

    if (!coreUri || !planningUri) {
      throw new Error(
        'MONGODB_URI_CORE and MONGODB_URI_PLANNING are required for --env=local.',
      );
    }
    if (
      coreUri.startsWith('mongodb+srv://') ||
      planningUri.startsWith('mongodb+srv://')
    ) {
      throw new Error(
        'Refusing mongodb+srv:// URI when --env=local is selected.',
      );
    }
    const coreHost = extractHost(coreUri);
    const planningHost = extractHost(planningUri);
    if (
      !APPROVED_LOCAL_HOSTS.has(coreHost) ||
      !APPROVED_LOCAL_HOSTS.has(planningHost)
    ) {
      throw new Error(
        `Refusing non-local host for --env=local (${coreHost}, ${planningHost}).`,
      );
    }
    if (
      coreDbName !== 'gastro_core_test' ||
      planningDbName !== 'gastro_planning_test'
    ) {
      throw new Error(
        `Refusing --env=local with non-test DB names (${coreDbName}, ${planningDbName}). Expected gastro_core_test and gastro_planning_test.`,
      );
    }

    return {
      env: 'local',
      coreUri,
      planningUri,
      coreUriRedacted: redactSensitiveString(coreUri),
      planningUriRedacted: redactSensitiveString(planningUri),
      coreDbName,
      planningDbName,
    };
  }

  // --env=atlas
  if (args.mode === 'apply' && !args.confirmAtlas) {
    throw new Error(
      'Refusing Atlas write (--env=atlas --apply) without explicit --confirm-atlas flag.',
    );
  }

  const coreUri = (
    envVars.ATLAS_SEED_CORE_URI ||
    envVars.ATLAS_TRANSFER_TARGET_URI ||
    ''
  ).trim();
  const planningUri = (
    envVars.ATLAS_SEED_PLANNING_URI ||
    envVars.ATLAS_SEED_CORE_URI ||
    envVars.ATLAS_TRANSFER_TARGET_URI ||
    ''
  ).trim();
  const allowedHostsRaw = (
    envVars.ATLAS_SEED_ALLOWED_HOSTS ||
    envVars.ATLAS_TRANSFER_ALLOWED_HOSTS ||
    ''
  ).trim();
  const coreDbName = (
    envVars.ATLAS_SEED_CORE_DB ||
    envVars.ATLAS_TRANSFER_TARGET_DB ||
    ''
  ).trim();
  const planningDbName = (envVars.ATLAS_SEED_PLANNING_DB || '').trim();

  if (!coreUri || !planningUri) {
    throw new Error(
      'ATLAS_SEED_CORE_URI (or ATLAS_TRANSFER_TARGET_URI) is required for --env=atlas.',
    );
  }
  if (!allowedHostsRaw) {
    throw new Error(
      'ATLAS_SEED_ALLOWED_HOSTS (or ATLAS_TRANSFER_ALLOWED_HOSTS) is required for --env=atlas.',
    );
  }
  if (!coreDbName || !planningDbName) {
    throw new Error(
      'Both ATLAS_SEED_CORE_DB and ATLAS_SEED_PLANNING_DB are required for --env=atlas.',
    );
  }

  const allowedHosts = new Set(
    allowedHostsRaw
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  const coreHost = extractHost(coreUri);
  const planningHost = extractHost(planningUri);

  if (
    APPROVED_LOCAL_HOSTS.has(coreHost) ||
    APPROVED_LOCAL_HOSTS.has(planningHost)
  ) {
    throw new Error(
      `Refusing local host (${coreHost}, ${planningHost}) when --env=atlas is selected.`,
    );
  }
  if (!allowedHosts.has(coreHost) || !allowedHosts.has(planningHost)) {
    throw new Error(
      `Refusing unapproved Atlas host (${coreHost}, ${planningHost}): not in allowlist.`,
    );
  }

  if (
    FORBIDDEN_DB_NAMES.has(coreDbName.toLowerCase()) ||
    FORBIDDEN_DB_NAMES.has(planningDbName.toLowerCase()) ||
    coreDbName === 'gastro_core_test' ||
    planningDbName === 'gastro_planning_test'
  ) {
    throw new Error(
      `Refusing forbidden Atlas database name (${coreDbName}, ${planningDbName}). Expected staging databases (e.g. gastro_core_staging, gastro_planning_staging).`,
    );
  }

  if (coreDbName === planningDbName) {
    throw new Error(
      `Refusing shared database "${coreDbName}" for both Core and Planning.`,
    );
  }

  return {
    env: 'atlas',
    coreUri,
    planningUri,
    coreUriRedacted: redactSensitiveString(coreUri),
    planningUriRedacted: redactSensitiveString(planningUri),
    coreDbName,
    planningDbName,
  };
}

async function main() {
  const args = parseSeedCliArgs(process.argv.slice(2));
  const target = resolveSeedTargetConfig(args, process.env);

  console.error(
    JSON.stringify({
      level: 'INFO',
      component: 'DemoSeederCli',
      selectedEnv: target.env,
      mode: args.mode,
      coreDbName: target.coreDbName,
      planningDbName: target.planningDbName,
      coreUriRedacted: target.coreUriRedacted,
      planningUriRedacted: target.planningUriRedacted,
    }),
  );

  const coreClient = new MongoClient(target.coreUri, {
    serverSelectionTimeoutMS: 8000,
  });
  const planningClient = new MongoClient(target.planningUri, {
    serverSelectionTimeoutMS: 8000,
  });

  try {
    await coreClient.connect();
    await planningClient.connect();

    const report = await executeDemoSeeding({
      coreDb: coreClient.db(target.coreDbName),
      planningDb: planningClient.db(target.planningDbName),
      coreDbName: target.coreDbName,
      planningDbName: target.planningDbName,
      mode: args.mode,
    });

    const serialized = JSON.stringify(
      {
        selectedEnv: target.env,
        coreUriRedacted: target.coreUriRedacted,
        planningUriRedacted: target.planningUriRedacted,
        ...report,
      },
      null,
      2,
    );

    if (args.reportOutPath) {
      const absOut = path.resolve(process.cwd(), args.reportOutPath);
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      fs.writeFileSync(absOut, `${serialized}\n`, 'utf8');
    }

    console.log(serialized);
  } finally {
    await coreClient.close();
    await planningClient.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        component: 'DemoSeederCli',
        error: err instanceof Error ? err.name : 'Error',
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  });
}
