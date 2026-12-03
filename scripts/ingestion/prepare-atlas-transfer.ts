import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';
import { MongoClient } from 'mongodb';
import {
  ALLOWED_ATLAS_COLLECTION,
  AtlasTransferPlanSummary,
  EXPECTED_CLUSTER01_BATCH_ID,
  planAtlasTransferDiff,
  validateAtlasTransferTarget,
} from '../../libs/shared/src/ingestion/atlas-transfer';
import { withIngestionDatabase } from '../../libs/shared/src/ingestion/ingestion.connection';
import { RESTAURANTS_COLLECTION } from '../../libs/shared/src/ingestion/ingestion.types';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function parseArgs(argv: readonly string[]): {
  batchId: string;
  reportOutPath?: string;
} {
  let batchId: string = EXPECTED_CLUSTER01_BATCH_ID;
  let reportOutPath: string | undefined;

  for (const arg of argv) {
    if (arg === '--apply') {
      throw new Error(
        'M10.2.6 is dry-run/preparation ONLY. Atlas writes (--apply) are strictly disabled.',
      );
    }
    if (arg.startsWith('--batch-id=')) {
      batchId = arg.slice('--batch-id='.length).trim();
    } else if (arg.startsWith('--report-out=')) {
      reportOutPath = arg.slice('--report-out='.length).trim();
    }
  }

  return { batchId, reportOutPath };
}

async function readLocalCluster01Records(
  batchId: string,
): Promise<Array<Record<string, unknown>>> {
  return withIngestionDatabase(async (db, config) => {
    if (config.dbName !== 'gastro_core_test') {
      throw new Error(
        `Source read must target gastro_core_test only, got "${config.dbName}".`,
      );
    }
    return db
      .collection<Record<string, unknown>>(RESTAURANTS_COLLECTION)
      .find({ ingestionBatchId: batchId })
      .sort({ externalSourceId: 1 })
      .toArray();
  });
}

async function runDryRun(): Promise<AtlasTransferPlanSummary> {
  const args = parseArgs(process.argv.slice(2));
  const sourceRecords = await readLocalCluster01Records(args.batchId);

  const missingEnvVars: string[] = [];
  if (!process.env.ATLAS_TRANSFER_TARGET_URI?.trim()) {
    missingEnvVars.push('ATLAS_TRANSFER_TARGET_URI');
  }
  if (!process.env.ATLAS_TRANSFER_ALLOWED_HOSTS?.trim()) {
    missingEnvVars.push('ATLAS_TRANSFER_ALLOWED_HOSTS');
  }
  if (!process.env.ATLAS_TRANSFER_TARGET_DB?.trim()) {
    missingEnvVars.push('ATLAS_TRANSFER_TARGET_DB');
  }

  if (missingEnvVars.length > 0) {
    const summary = planAtlasTransferDiff({
      sourceRecords,
      targetDocs: null,
      targetClusterHost: null,
      targetDbName: null,
      unresolvedTargetConfig: missingEnvVars,
      expectedBatchId: args.batchId,
    });
    return summary;
  }

  const target = validateAtlasTransferTarget(process.env);
  const client = new MongoClient(target.uri, {
    serverSelectionTimeoutMS: 8000,
  });

  try {
    await client.connect();
    const db = client.db(target.dbName);
    // Read-only query on restaurants collection only; zero writes.
    const targetDocs = await db
      .collection<Record<string, unknown>>(ALLOWED_ATLAS_COLLECTION)
      .find(
        {},
        {
          projection: {
            externalSource: 1,
            externalSourceId: 1,
            tenQuan: 1,
            diaChi: 1,
            cityId: 1,
            lat: 1,
            lon: 1,
            diemTrungBinh: 1,
            rawRating: 1,
            ratingScale: 1,
            _ratingNormalized: 1,
            importedRating: 1,
            importedRawRating: 1,
            importedRatingScale: 1,
            ratingSource: 1,
            foodyReviewsCount: 1,
            giaCa: 1,
            gioMoCua: 1,
            tags: 1,
            avatarUrl: 1,
            urlGoc: 1,
            slug: 1,
            contactPhone: 1,
            status: 1,
            requiresManualReview: 1,
            quarantineReason: 1,
          },
        },
      )
      .toArray();

    return planAtlasTransferDiff({
      sourceRecords,
      targetDocs,
      targetClusterHost: target.primaryHost,
      targetDbName: target.dbName,
      expectedBatchId: args.batchId,
    });
  } finally {
    await client.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const summary = await runDryRun();
  const serialized = JSON.stringify(summary, null, 2);

  if (args.reportOutPath) {
    const absOut = path.resolve(process.cwd(), args.reportOutPath);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, `${serialized}\n`, 'utf8');
  }

  console.log(serialized);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        component: 'AtlasTransferPreparation',
        error: err instanceof Error ? err.name : 'Error',
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  });
}
