import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertSafeLocalSmokeConfig } from './smoke-test.mjs';

const SMOKE_SCRIPT_PATH = fileURLToPath(
  new URL('./smoke-test.mjs', import.meta.url),
);
const LOCAL_GATEWAY = 'http://127.0.0.1:8080';

test('allows localhost and 127.0.0.1 smoke targets and local MongoDB URIs', () => {
  assert.doesNotThrow(() =>
    assertSafeLocalSmokeConfig('http://localhost:8080', {
      MONGODB_URI: 'mongodb://localhost:27017/gastro_core_test',
      MONGODB_URI_CORE: 'mongodb://user:pass@127.0.0.1:27017/gastro_core_test',
      MONGODB_URI_PLANNING: 'mongodb://[::1]:27017/gastro_planning_test',
      MONGO_HOST: 'localhost',
    }),
  );

  assert.doesNotThrow(() =>
    assertSafeLocalSmokeConfig('http://127.0.0.1:8080', {
      MONGO_HOST: '127.0.0.1',
    }),
  );
});

test('allows explicitly approved Docker Compose MongoDB service hostnames', () => {
  assert.doesNotThrow(() =>
    assertSafeLocalSmokeConfig(LOCAL_GATEWAY, {
      CORE_MONGODB_URI:
        'mongodb://coreUser:localPass@mongo-test:27017/gastro_core_test?authSource=gastro_core_test',
      PLANNING_MONGODB_URI:
        'mongodb://planUser:localPass@gastrowise-mongo-test:27017/gastro_planning_test',
      MONGO_HOST: 'mongo-test',
    }),
  );

  assert.doesNotThrow(() =>
    assertSafeLocalSmokeConfig(LOCAL_GATEWAY, {
      CORE_MONGODB_URI: '',
      MONGODB_URI_CORE: '',
      PLANNING_MONGODB_URI: '',
      MONGODB_URI_PLANNING: '',
      MONGODB_URI: '',
      MONGO_HOST: 'gastrowise-mongo-test',
    }),
  );
});

test('rejects remote mongodb:// hostname without leaking credentials or raw URI', () => {
  const secretUser = 'smokeRemoteUser';
  const secretPass = 'SmokeRemoteSecret999!';
  const remoteHost = 'db.staging.gastrowise.vn';
  const uri = `mongodb://${secretUser}:${secretPass}@${remoteHost}:27017/gastro_core`;

  assert.throws(
    () => assertSafeLocalSmokeConfig(LOCAL_GATEWAY, { MONGODB_URI_CORE: uri }),
    (err) => {
      assert.match(err.message, /non-local MongoDB host detected in MONGODB_URI_CORE/i);
      assert.doesNotMatch(err.message, new RegExp(secretUser));
      assert.doesNotMatch(err.message, new RegExp(secretPass));
      assert.doesNotMatch(err.message, new RegExp(remoteHost));
      assert.doesNotMatch(err.message, /mongodb:\/\//i);
      return true;
    },
  );
});

test('rejects MongoDB Atlas mongodb+srv:// URI without leaking credentials', () => {
  const secretUser = 'atlasSmokeUser';
  const secretPass = 'AtlasSmokePass777!';
  const uri = `mongodb+srv://${secretUser}:${secretPass}@cluster01.abcde.mongodb.net/gastrowise?retryWrites=true`;

  assert.throws(
    () => assertSafeLocalSmokeConfig(LOCAL_GATEWAY, { MONGODB_URI: uri }),
    (err) => {
      assert.match(err.message, /mongodb\+srv:\/\/.*forbidden in MONGODB_URI/i);
      assert.doesNotMatch(err.message, new RegExp(secretUser));
      assert.doesNotMatch(err.message, new RegExp(secretPass));
      assert.doesNotMatch(err.message, /cluster01\.abcde\.mongodb\.net/);
      return true;
    },
  );
});

test('rejects private IP remote hosts (10.x, 172.16.x, 192.168.x)', () => {
  const secretPass = 'PrivateNetPass321!';
  const privateHosts = [
    `mongodb://svc:${secretPass}@10.0.12.45:27017/gastro_core`,
    `mongodb://svc:${secretPass}@172.16.0.10:27017/gastro_core`,
    `mongodb://svc:${secretPass}@192.168.1.50:27017/gastro_planning`,
  ];

  for (const uri of privateHosts) {
    assert.throws(
      () => assertSafeLocalSmokeConfig(LOCAL_GATEWAY, { CORE_MONGODB_URI: uri }),
      (err) => {
        assert.match(err.message, /non-local MongoDB host detected in CORE_MONGODB_URI/i);
        assert.doesNotMatch(err.message, new RegExp(secretPass));
        return true;
      },
    );
  }

  assert.throws(
    () => assertSafeLocalSmokeConfig(LOCAL_GATEWAY, { MONGO_HOST: '10.0.12.45' }),
    (err) => {
      assert.match(err.message, /non-local MongoDB host detected in MONGO_HOST/i);
      assert.doesNotMatch(err.message, /10\.0\.12\.45/);
      return true;
    },
  );
});

test('rejects mixed local/remote replica seed lists without leaking credentials', () => {
  const secretPass = 'ReplicaSecret654!';
  const mixedSeedUri = `mongodb://replUser:${secretPass}@localhost:27017,db-replica-2.internal:27017/gastro_core?replicaSet=rs0`;

  assert.throws(
    () =>
      assertSafeLocalSmokeConfig(LOCAL_GATEWAY, {
        MONGODB_URI_PLANNING: mixedSeedUri,
      }),
    (err) => {
      assert.match(err.message, /non-local MongoDB host detected in MONGODB_URI_PLANNING/i);
      assert.doesNotMatch(err.message, new RegExp(secretPass));
      assert.doesNotMatch(err.message, /db-replica-2\.internal/);
      return true;
    },
  );
});

test('rejects malformed MongoDB URIs without leaking raw values', () => {
  const secretPass = 'MalformedSecret888!';
  const malformedCases = [
    'not-a-uri',
    'http://localhost:27017/gastro_core_test',
    'mongodb://',
    `mongodb://user:${secretPass}@`,
    'mongodb://localhost:notaport/gastro_core_test',
    'mongodb://localhost:27017,/gastro_core_test',
    'mongodb://localhost:27017 /gastro_core_test',
  ];

  for (const uri of malformedCases) {
    assert.throws(
      () => assertSafeLocalSmokeConfig(LOCAL_GATEWAY, { PLANNING_MONGODB_URI: uri }),
      (err) => {
        assert.match(err.message, /malformed|unsupported/i);
        assert.doesNotMatch(err.message, new RegExp(secretPass));
        return true;
      },
    );
  }
});

test('validates all recognized MongoDB URI and host environment variable aliases', () => {
  const secretPass = 'AliasSecret555!';
  const remoteUri = `mongodb://u:${secretPass}@remote.db.example.com:27017/prod`;

  const uriAliases = [
    'MONGODB_URI',
    'MONGODB_URI_CORE',
    'MONGODB_URI_PLANNING',
    'CORE_MONGODB_URI',
    'PLANNING_MONGODB_URI',
    'BACKUP_MONGO_URI',
    'MONGO_URI',
    'GASTRO_MONGO_URL',
  ];

  for (const envKey of uriAliases) {
    assert.throws(
      () => assertSafeLocalSmokeConfig(LOCAL_GATEWAY, { [envKey]: remoteUri }),
      (err) => {
        assert.match(err.message, new RegExp(envKey));
        assert.doesNotMatch(err.message, new RegExp(secretPass));
        return true;
      },
    );
  }

  for (const hostKey of ['MONGO_HOST', 'MONGODB_HOST', 'CORE_MONGO_HOST']) {
    assert.throws(
      () =>
        assertSafeLocalSmokeConfig(LOCAL_GATEWAY, {
          [hostKey]: 'prod-mongo.example.com',
        }),
      (err) => {
        assert.match(err.message, new RegExp(hostKey));
        assert.doesNotMatch(err.message, /prod-mongo\.example\.com/);
        return true;
      },
    );
  }
});

test('rejects non-local or malformed SMOKE_BASE_URL targets', () => {
  assert.throws(
    () => assertSafeLocalSmokeConfig('https://api.gastrowise.vn', {}),
    /non-local host/i,
  );
  assert.throws(
    () => assertSafeLocalSmokeConfig('http://10.0.0.5:8080', {}),
    /non-local host/i,
  );
  assert.throws(
    () => assertSafeLocalSmokeConfig('not-a-url', {}),
    /Invalid SMOKE_BASE_URL/i,
  );
});

test('CLI subprocess exits non-zero and prints zero credentials on unsafe env vars', () => {
  const secretPass = 'CliSmokeSecret444!';
  const run = spawnSync(process.execPath, [SMOKE_SCRIPT_PATH], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '',
      SMOKE_BASE_URL: LOCAL_GATEWAY,
      BACKUP_MONGO_URI: `mongodb://cliUser:${secretPass}@remote-backup.example.com:27017/gastrowise`,
    },
  });

  assert.notEqual(run.status, 0);
  const combined = `${run.stdout || ''}\n${run.stderr || ''}`;
  assert.match(combined, /BACKUP_MONGO_URI/);
  assert.doesNotMatch(combined, new RegExp(secretPass));
  assert.doesNotMatch(combined, /cliUser/);
  assert.doesNotMatch(combined, /remote-backup\.example\.com/);
});
