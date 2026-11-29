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

test('rejects non-local, credential-bearing, unsupported-protocol, or malformed SMOKE_BASE_URL without leaking input', () => {
  const secretUser = 'smokeUrlUser';
  const secretPass = 'SmokeUrlSecret123!';
  const querySecret = 'SmokeQueryToken987';
  const fragSecret = 'SmokeFragSecret654';
  const remoteHost = 'api.gastrowise.vn';
  const privateIp = '10.0.0.5';

  // Malformed SMOKE_BASE_URL must not leak supplied content
  const malformedUrls = [
    `not-a-url?token=${querySecret}#${fragSecret}`,
    `://${secretUser}:${secretPass}@${remoteHost}/path?token=${querySecret}#${fragSecret}`,
    `http://${secretUser}:${secretPass}@bad host:8080/?apiKey=${querySecret}#${fragSecret}`,
    '',
    '   ',
  ];
  for (const badUrl of malformedUrls) {
    assert.throws(
      () => assertSafeLocalSmokeConfig(badUrl, {}),
      (err) => {
        assert.match(err.message, /Invalid SMOKE_BASE_URL/i);
        assert.doesNotMatch(err.message, new RegExp(secretUser));
        assert.doesNotMatch(err.message, new RegExp(secretPass));
        assert.doesNotMatch(err.message, new RegExp(querySecret));
        assert.doesNotMatch(err.message, new RegExp(fragSecret));
        assert.doesNotMatch(err.message, new RegExp(remoteHost));
        return true;
      },
    );
  }

  // URL containing username/password must be rejected even on localhost / 127.0.0.1
  const credentialUrls = [
    `http://${secretUser}:${secretPass}@127.0.0.1:8080`,
    `http://${secretUser}:${secretPass}@localhost:8080`,
    `https://${secretUser}@localhost:8443`,
    'http://@127.0.0.1:8080',
  ];
  for (const credUrl of credentialUrls) {
    assert.throws(
      () => assertSafeLocalSmokeConfig(credUrl, {}),
      (err) => {
        assert.match(err.message, /embedded URL credentials are forbidden in SMOKE_BASE_URL/i);
        assert.doesNotMatch(err.message, new RegExp(secretUser));
        assert.doesNotMatch(err.message, new RegExp(secretPass));
        return true;
      },
    );
  }

  // Unsupported protocols must be rejected without leaking details
  const unsupportedProtocolUrls = [
    'ftp://localhost:21',
    `file:///etc/passwd?secret=${querySecret}`,
    'ws://127.0.0.1:8080',
    `javascript:alert('${secretPass}')`,
  ];
  for (const protoUrl of unsupportedProtocolUrls) {
    assert.throws(
      () => assertSafeLocalSmokeConfig(protoUrl, {}),
      (err) => {
        assert.match(err.message, /unsupported URL protocol in SMOKE_BASE_URL/i);
        assert.doesNotMatch(err.message, new RegExp(secretPass));
        assert.doesNotMatch(err.message, new RegExp(querySecret));
        assert.doesNotMatch(err.message, /\/etc\/passwd/);
        return true;
      },
    );
  }

  // Remote hostname & private IP targets must be rejected without leaking host/IP/query
  for (const remoteUrl of [
    `https://${remoteHost}?token=${querySecret}#${fragSecret}`,
    `http://${privateIp}:8080?key=${querySecret}`,
  ]) {
    assert.throws(
      () => assertSafeLocalSmokeConfig(remoteUrl, {}),
      (err) => {
        assert.match(err.message, /non-local host detected in SMOKE_BASE_URL/i);
        assert.doesNotMatch(err.message, new RegExp(remoteHost));
        assert.doesNotMatch(err.message, /10\.0\.0\.5/);
        assert.doesNotMatch(err.message, new RegExp(querySecret));
        assert.doesNotMatch(err.message, new RegExp(fragSecret));
        return true;
      },
    );
  }

  // Local URL with query string or fragment must be rejected without leaking secrets
  assert.throws(
    () =>
      assertSafeLocalSmokeConfig(
        `http://127.0.0.1:8080/?apiKey=${querySecret}#${fragSecret}`,
        {},
      ),
    (err) => {
      assert.match(err.message, /Invalid SMOKE_BASE_URL/i);
      assert.doesNotMatch(err.message, new RegExp(querySecret));
      assert.doesNotMatch(err.message, new RegExp(fragSecret));
      return true;
    },
  );
});

test('CLI subprocess exits non-zero and prints zero credentials, query secrets, or rejected hosts on unsafe SMOKE_BASE_URL or Mongo env', () => {
  const secretPass = 'CliSmokeSecret444!';
  const querySecret = 'CliQuerySecret888';
  const rejectedHost = 'internal-prod.gastrowise.vn';

  const mongoRun = spawnSync(process.execPath, [SMOKE_SCRIPT_PATH], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '',
      SMOKE_BASE_URL: LOCAL_GATEWAY,
      BACKUP_MONGO_URI: `mongodb://cliUser:${secretPass}@remote-backup.example.com:27017/gastrowise`,
    },
  });

  assert.notEqual(mongoRun.status, 0);
  const mongoOut = `${mongoRun.stdout || ''}\n${mongoRun.stderr || ''}`;
  assert.match(mongoOut, /BACKUP_MONGO_URI/);
  assert.doesNotMatch(mongoOut, new RegExp(secretPass));
  assert.doesNotMatch(mongoOut, /cliUser/);
  assert.doesNotMatch(mongoOut, /remote-backup\.example\.com/);

  // CLI subprocess with malformed SMOKE_BASE_URL carrying credentials & query secret
  const malformedUrlRun = spawnSync(process.execPath, [SMOKE_SCRIPT_PATH], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '',
      SMOKE_BASE_URL: `http://cliUrlUser:${secretPass}@bad host:8080/?token=${querySecret}`,
    },
  });
  assert.notEqual(malformedUrlRun.status, 0);
  const malformedOut = `${malformedUrlRun.stdout || ''}\n${malformedUrlRun.stderr || ''}`;
  assert.match(malformedOut, /Invalid SMOKE_BASE_URL/);
  assert.doesNotMatch(malformedOut, /cliUrlUser/);
  assert.doesNotMatch(malformedOut, new RegExp(secretPass));
  assert.doesNotMatch(malformedOut, new RegExp(querySecret));

  // CLI subprocess with credential-bearing localhost SMOKE_BASE_URL
  const credUrlRun = spawnSync(process.execPath, [SMOKE_SCRIPT_PATH], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '',
      SMOKE_BASE_URL: `http://cliLocalUser:${secretPass}@127.0.0.1:8080`,
    },
  });
  assert.notEqual(credUrlRun.status, 0);
  const credOut = `${credUrlRun.stdout || ''}\n${credUrlRun.stderr || ''}`;
  assert.match(credOut, /embedded URL credentials are forbidden in SMOKE_BASE_URL/);
  assert.doesNotMatch(credOut, /cliLocalUser/);
  assert.doesNotMatch(credOut, new RegExp(secretPass));

  // CLI subprocess with remote SMOKE_BASE_URL must not echo rejected hostname or query token
  const remoteUrlRun = spawnSync(process.execPath, [SMOKE_SCRIPT_PATH], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '',
      SMOKE_BASE_URL: `https://${rejectedHost}/health?key=${querySecret}`,
    },
  });
  assert.notEqual(remoteUrlRun.status, 0);
  const remoteOut = `${remoteUrlRun.stdout || ''}\n${remoteUrlRun.stderr || ''}`;
  assert.match(remoteOut, /non-local host detected in SMOKE_BASE_URL/);
  assert.doesNotMatch(remoteOut, new RegExp(rejectedHost));
  assert.doesNotMatch(remoteOut, new RegExp(querySecret));
});
