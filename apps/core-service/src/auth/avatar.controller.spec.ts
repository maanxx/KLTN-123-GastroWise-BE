import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { mongo } from 'mongoose';
import { PassThrough, Readable, Writable } from 'stream';
import request from 'supertest';
import { AvatarController } from './avatar.controller';
import { AvatarStorageService } from './avatar-storage.service';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import {
  extractStoredAvatarId,
  MAX_AVATAR_FILE_SIZE_BYTES,
} from './avatar-upload.util';

interface FakeMetadata {
  kind?: string;
  ownerId?: string;
  contentType?: string;
  schemaVersion?: number;
}
interface FakeFile {
  _id: mongo.ObjectId;
  length: number;
  metadata?: FakeMetadata;
  data: Buffer;
}
interface FakeFilter {
  _id?: mongo.ObjectId;
  'metadata.kind'?: string;
  'metadata.ownerId'?: string;
}

/** Minimal in-memory stand-in for a GridFS bucket (same calls the service uses). */
class FakeAvatarBucket {
  files = new Map<string, FakeFile>();
  failUpload = false;
  failFind = false;
  failDownload = false;

  openUploadStreamWithId(
    id: mongo.ObjectId,
    _name: string,
    opts?: { metadata?: FakeMetadata },
  ) {
    const chunks: Buffer[] = [];
    const fail = this.failUpload;
    return new Writable({
      write: (chunk: Buffer, _enc, cb) => {
        if (fail) return cb(new Error('connection reset'));
        chunks.push(Buffer.from(chunk));
        cb();
      },
      final: (cb) => {
        const data = Buffer.concat(chunks);
        this.files.set(id.toHexString(), {
          _id: id,
          length: data.length,
          metadata: opts?.metadata,
          data,
        });
        cb();
      },
    });
  }

  openDownloadStream(id: mongo.ObjectId) {
    if (this.failDownload) {
      const s = new PassThrough();
      process.nextTick(() => s.destroy(new Error('chunk missing')));
      return s;
    }
    return Readable.from([this.files.get(id.toHexString())?.data]);
  }

  find(filter: FakeFilter) {
    const run = (): Promise<FakeFile[]> => {
      if (this.failFind) {
        return Promise.reject(new Error('server selection timed out'));
      }
      return Promise.resolve(
        [...this.files.values()].filter(
          (f) =>
            (!filter._id || f._id.equals(filter._id)) &&
            (!filter['metadata.kind'] ||
              f.metadata?.kind === filter['metadata.kind']) &&
            (!filter['metadata.ownerId'] ||
              f.metadata?.ownerId === filter['metadata.ownerId']),
        ),
      );
    };
    const cursor = {
      limit: () => cursor,
      next: async (): Promise<FakeFile | null> => (await run())[0] ?? null,
      toArray: run,
    };
    return cursor;
  }

  delete(id: mongo.ObjectId): Promise<void> {
    return this.files.delete(id.toHexString())
      ? Promise.resolve()
      : Promise.reject(new Error('FileNotFound'));
  }
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-png-body-for-tests'),
]);
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('jpeg-body'),
]);
const OWNER = '64b000000000000000000001';

/** Typed access to the `{ picture }` upload response. */
const pictureOf = (res: request.Response): string =>
  (res.body as { picture: string }).picture;
const idOf = (res: request.Response): string =>
  extractStoredAvatarId(pictureOf(res)) as string;

describe('AvatarController (GridFS avatar storage, HTTP)', () => {
  let app: INestApplication;
  let bucket: FakeAvatarBucket;
  let profile: { picture?: string } | Error;
  const authService = {
    getProfile: jest.fn(() =>
      profile instanceof Error
        ? Promise.reject(profile)
        : Promise.resolve(profile),
    ),
  };
  const prevGateway = process.env.PUBLIC_GATEWAY_URL;

  async function createApp(sharedBucket: FakeAvatarBucket) {
    const moduleRef = await Test.createTestingModule({
      controllers: [AvatarController],
      providers: [
        AvatarStorageService,
        { provide: getConnectionToken(), useValue: { db: {} } },
        { provide: AuthService, useValue: authService },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          const req = ctx.switchToHttp().getRequest<{
            headers: Record<string, string | undefined>;
            user?: { sub: string; email: string };
          }>();
          if (!req.headers.authorization) return false;
          req.user = { sub: OWNER, email: 'u@example.com' };
          return true;
        },
      })
      .compile();
    const storage = moduleRef.get(AvatarStorageService);
    jest
      .spyOn(storage as unknown as { getBucket: () => unknown }, 'getBucket')
      .mockImplementation(() => sharedBucket);
    const nest = moduleRef.createNestApplication();
    nest.setGlobalPrefix('api/v1');
    await nest.init();
    return nest;
  }

  const server = (target: INestApplication) =>
    target.getHttpServer() as Parameters<typeof request>[0];

  const upload = (
    target: INestApplication,
    data: Buffer,
    filename: string,
    contentType: string,
  ) =>
    request(server(target))
      .post('/api/v1/auth/avatar')
      .set('Authorization', 'Bearer test')
      .attach('file', data, { filename, contentType });

  beforeEach(async () => {
    process.env.PUBLIC_GATEWAY_URL = 'https://api.gastrowise.test/';
    bucket = new FakeAvatarBucket();
    profile = { picture: undefined };
    authService.getProfile.mockClear();
    app = await createApp(bucket);
  });

  afterEach(async () => {
    await app.close();
    if (prevGateway === undefined) delete process.env.PUBLIC_GATEWAY_URL;
    else process.env.PUBLIC_GATEWAY_URL = prevGateway;
  });

  it('uploads a valid PNG and keeps the { picture } response contract', async () => {
    const res = await upload(app, PNG, 'me.png', 'image/png').expect(201);
    expect(Object.keys(res.body as object)).toEqual(['picture']);
    expect(pictureOf(res)).toMatch(
      /^https:\/\/api\.gastrowise\.test\/api\/v1\/media\/avatars\/[a-f0-9]{24}$/,
    );
    // Matches UpdateProfileDto.picture (http(s) URL) so PATCH /auth/profile accepts it.
    expect(pictureOf(res)).toMatch(/^(?:https?:\/\/\S+|\/uploads\/\S+)?$/);

    const id = idOf(res);
    expect(bucket.files.get(id)?.metadata).toEqual({
      kind: 'avatar',
      ownerId: OWNER,
      contentType: 'image/png',
      schemaVersion: 1,
    });
  });

  it('reads the image back with safe headers', async () => {
    const up = await upload(app, JPEG, 'me.jpg', 'image/jpeg').expect(201);
    const id = idOf(up);

    const res = await request(server(app))
      .get(`/api/v1/media/avatars/${id}`)
      .buffer(true)
      .parse((r, cb) => {
        const parts: Buffer[] = [];
        r.on('data', (c: Buffer) => parts.push(c));
        r.on('end', () => cb(null, Buffer.concat(parts)));
      })
      .expect(200);
    expect(Buffer.compare(res.body as Buffer, JPEG)).toBe(0);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toContain('immutable');
    expect(res.headers['content-security-policy']).toContain('sandbox');
  });

  it('serves a stored avatar from a new app instance (no local disk involved)', async () => {
    const up = await upload(app, PNG, 'me.png', 'image/png').expect(201);
    const id = idOf(up);
    await app.close();

    app = await createApp(bucket);
    await request(server(app))
      .get(`/api/v1/media/avatars/${id}`)
      .expect(200)
      .expect('Content-Type', 'image/png');
  });

  it('rejects files over 5 MB with 413 and stores nothing', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_AVATAR_FILE_SIZE_BYTES)]);
    await upload(app, big, 'big.png', 'image/png').expect(413);
    expect(bucket.files.size).toBe(0);
  });

  it.each([
    [
      'HTML disguised as PNG',
      Buffer.from('<html><script>x</script></html>'),
      'a.png',
      'image/png',
    ],
    ['PNG bytes declared as JPEG', PNG, 'a.jpg', 'image/jpeg'],
    [
      'SVG',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      'a.svg',
      'image/svg+xml',
    ],
    ['executable name', PNG, 'a.php', 'image/png'],
  ])(
    'rejects %s with 400 and stores nothing',
    async (_label, data, name, type) => {
      await upload(app, data as Buffer, name, type).expect(400);
      expect(bucket.files.size).toBe(0);
    },
  );

  it('requires a file and authentication', async () => {
    await request(server(app))
      .post('/api/v1/auth/avatar')
      .set('Authorization', 'Bearer test')
      .expect(400);
    await request(server(app))
      .post('/api/v1/auth/avatar')
      .attach('file', PNG, { filename: 'a.png', contentType: 'image/png' })
      .expect(403);
  });

  it.each([
    'abc',
    'aaaaaaaaaaaa',
    'zzzzzzzzzzzzzzzzzzzzzzzz',
    '64b0000000000000000000011',
  ])('returns 400 for invalid avatar id %s', async (id) => {
    await request(server(app)).get(`/api/v1/media/avatars/${id}`).expect(400);
  });

  it('returns 404 for an unknown avatar id', async () => {
    await request(server(app))
      .get('/api/v1/media/avatars/64b0000000000000000000ff')
      .expect(404);
  });

  it('returns 503 (not 500) when the database lookup fails', async () => {
    bucket.failFind = true;
    const res = await request(server(app))
      .get('/api/v1/media/avatars/64b0000000000000000000ff')
      .expect(503);
    expect(JSON.stringify(res.body)).not.toContain('server selection');
  });

  it('returns 503 when the stored stream fails before any byte is sent', async () => {
    const up = await upload(app, PNG, 'me.png', 'image/png').expect(201);
    bucket.failDownload = true;
    await request(server(app))
      .get(`/api/v1/media/avatars/${idOf(up)}`)
      .expect(503);
  });

  it('keeps the current avatar working when a new upload fails', async () => {
    const first = await upload(app, PNG, 'me.png', 'image/png').expect(201);
    profile = { picture: pictureOf(first) };

    bucket.failUpload = true;
    const res = await upload(app, JPEG, 'new.jpg', 'image/jpeg').expect(503);
    expect(JSON.stringify(res.body)).not.toContain('connection reset');
    bucket.failUpload = false;

    expect(bucket.files.size).toBe(1);
    await request(server(app))
      .get(`/api/v1/media/avatars/${idOf(first)}`)
      .expect(200);
  });

  it('keeps the profile avatar and the newest upload, removes older unused uploads', async () => {
    const a = await upload(app, PNG, 'a.png', 'image/png').expect(201);
    profile = { picture: pictureOf(a) };
    const b = await upload(app, PNG, 'b.png', 'image/png').expect(201);
    const c = await upload(app, PNG, 'c.png', 'image/png').expect(201);

    const ids = [...bucket.files.keys()];
    expect(ids).toContain(idOf(a));
    expect(ids).toContain(idOf(c));
    expect(ids).not.toContain(idOf(b));
    expect(ids).toHaveLength(2);
  });

  it('never deletes anything when the profile cannot be read', async () => {
    await upload(app, PNG, 'a.png', 'image/png').expect(201);
    profile = new Error('db down');
    await upload(app, PNG, 'b.png', 'image/png').expect(201);
    expect(bucket.files.size).toBe(2);
  });

  it('does not touch avatars of other users or legacy /uploads URLs', async () => {
    const otherId = new mongo.ObjectId();
    bucket.files.set(otherId.toHexString(), {
      _id: otherId,
      length: PNG.length,
      metadata: {
        kind: 'avatar',
        ownerId: 'someone-else',
        contentType: 'image/png',
      },
      data: PNG,
    });
    profile = {
      picture: 'https://api.gastrowise.test/uploads/avatars/old.png',
    };
    await upload(app, PNG, 'a.png', 'image/png').expect(201);
    await upload(app, PNG, 'b.png', 'image/png').expect(201);
    expect(bucket.files.has(otherId.toHexString())).toBe(true);
    expect(bucket.files.size).toBe(2);
  });
});

describe('extractStoredAvatarId', () => {
  it('only recognises GridFS avatar URLs', () => {
    expect(
      extractStoredAvatarId(
        'https://x.test/api/v1/media/avatars/64B000000000000000000001?v=1',
      ),
    ).toBe('64b000000000000000000001');
    expect(extractStoredAvatarId('/uploads/avatars/uuid.png')).toBeNull();
    expect(
      extractStoredAvatarId('https://lh3.googleusercontent.com/a/x'),
    ).toBeNull();
    expect(extractStoredAvatarId(undefined)).toBeNull();
  });
});
