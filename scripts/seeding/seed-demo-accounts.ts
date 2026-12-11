import { MongoClient } from 'mongodb';
import {
  executeDemoAccountsSeeding,
  readDemoPassword,
  resolveDemoAccountsTarget,
} from '../../libs/shared/src/seeding/demo-accounts';
import { redactSensitiveString } from '../../libs/shared/src/migrations/migration.types';

/**
 * Local demo accounts seeder. Reads only process.env (no .env file is loaded,
 * so a production .env can never be picked up by accident).
 *
 *   MONGODB_URI_CORE=mongodb://127.0.0.1:<port> \
 *   MONGODB_URI_PLANNING=mongodb://127.0.0.1:<port> \
 *   GASTROWISE_DEMO_PASSWORD=... npm run seed:demo-accounts -- [--apply] [--reset]
 */
export interface DemoAccountsCliArgs {
  mode: 'dry-run' | 'apply';
  reset: boolean;
}

export function parseDemoAccountsArgs(
  argv: readonly string[],
): DemoAccountsCliArgs {
  let mode: 'dry-run' | 'apply' = 'dry-run';
  let reset = false;
  for (const arg of argv) {
    if (arg === '--apply') mode = 'apply';
    else if (arg === '--dry-run') mode = 'dry-run';
    else if (arg === '--reset') reset = true;
    else throw new Error(`Unknown argument "${arg}".`);
  }
  return { mode, reset };
}

async function main() {
  const args = parseDemoAccountsArgs(process.argv.slice(2));
  const target = resolveDemoAccountsTarget(process.env);
  const password = readDemoPassword(process.env);

  console.error(
    JSON.stringify({
      component: 'DemoAccountsSeeder',
      mode: args.mode,
      reset: args.reset,
      coreUri: redactSensitiveString(target.coreUri),
      planningUri: redactSensitiveString(target.planningUri),
      coreDbName: target.coreDbName,
      planningDbName: target.planningDbName,
    }),
  );

  const core = new MongoClient(target.coreUri, {
    serverSelectionTimeoutMS: 5000,
  });
  const planning = new MongoClient(target.planningUri, {
    serverSelectionTimeoutMS: 5000,
  });
  try {
    await core.connect();
    await planning.connect();
    const report = await executeDemoAccountsSeeding({
      coreDb: core.db(target.coreDbName),
      planningDb: planning.db(target.planningDbName),
      password,
      mode: args.mode,
      reset: args.reset,
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await core.close();
    await planning.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    // Error messages never contain the password (see readDemoPassword).
    console.error(
      JSON.stringify({
        component: 'DemoAccountsSeeder',
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  });
}
