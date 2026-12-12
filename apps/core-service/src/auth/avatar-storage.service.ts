import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, mongo } from 'mongoose';
import type { Readable } from 'stream';
import {
  ALLOWED_AVATAR_MIME_TO_EXT,
  AVATAR_ID_PATTERN,
} from './avatar-upload.util';

/** GridFS bucket: collections `avatars.files` and `avatars.chunks`. */
export const AVATAR_BUCKET_NAME = 'avatars';
const AVATAR_KIND = 'avatar';
const STORAGE_UNAVAILABLE = 'Avatar storage is temporarily unavailable';

export interface StoredAvatar {
  id: string;
  contentType: string;
  length: number;
}

export interface AvatarDownload {
  contentType: string;
  length: number;
  stream: Readable;
}

type AvatarBucket = Pick<
  mongo.GridFSBucket,
  'openUploadStreamWithId' | 'openDownloadStream' | 'find' | 'delete'
>;

/**
 * Stores user avatars in MongoDB GridFS so they survive restarts of hosts
 * with an ephemeral filesystem (Render Free). Only the bytes and a small
 * metadata document are stored; the user document keeps the public URL.
 */
@Injectable()
export class AvatarStorageService {
  private readonly logger = new Logger(AvatarStorageService.name);

  constructor(@InjectConnection() private readonly connection: Connection) {}

  protected getBucket(): AvatarBucket {
    const db = this.connection?.db;
    if (!db) {
      throw new ServiceUnavailableException(STORAGE_UNAVAILABLE);
    }
    return new mongo.GridFSBucket(db, { bucketName: AVATAR_BUCKET_NAME });
  }

  /**
   * Writes a verified image. `contentType` must be the type detected from the
   * bytes, never the client's claim. On failure no partial file is left.
   */
  async save(
    ownerId: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<StoredAvatar> {
    if (!ALLOWED_AVATAR_MIME_TO_EXT[contentType]) {
      throw new BadRequestException('Unsupported image type');
    }
    const bucket = this.getBucket();
    const id = new mongo.ObjectId();
    try {
      await new Promise<void>((resolve, reject) => {
        const upload = bucket.openUploadStreamWithId(id, id.toHexString(), {
          metadata: {
            kind: AVATAR_KIND,
            ownerId,
            contentType,
            schemaVersion: 1,
          },
        });
        upload.once('error', reject);
        upload.once('finish', () => resolve());
        upload.end(buffer);
      });
    } catch (err) {
      this.logger.error(
        `Avatar upload to GridFS failed: ${(err as Error)?.message ?? err}`,
      );
      await bucket.delete(id).catch(() => undefined);
      throw new ServiceUnavailableException(STORAGE_UNAVAILABLE);
    }
    return { id: id.toHexString(), contentType, length: buffer.length };
  }

  /** Opens a stored avatar for reading. 400 bad id, 404 missing, 503 DB down. */
  async open(id: string): Promise<AvatarDownload> {
    if (typeof id !== 'string' || !AVATAR_ID_PATTERN.test(id)) {
      throw new BadRequestException('Invalid avatar id');
    }
    const objectId = new mongo.ObjectId(id);
    const bucket = this.getBucket();

    let file: mongo.GridFSFile | null;
    try {
      file = await bucket
        .find({ _id: objectId, 'metadata.kind': AVATAR_KIND })
        .limit(1)
        .next();
    } catch (err) {
      this.logger.error(
        `Avatar lookup failed: ${(err as Error)?.message ?? err}`,
      );
      throw new ServiceUnavailableException(STORAGE_UNAVAILABLE);
    }

    const contentType: unknown = file?.metadata?.contentType;
    if (
      !file ||
      typeof contentType !== 'string' ||
      !ALLOWED_AVATAR_MIME_TO_EXT[contentType]
    ) {
      throw new NotFoundException('Avatar not found');
    }

    return {
      contentType,
      length: file.length,
      stream: bucket.openDownloadStream(objectId),
    };
  }

  /**
   * Deletes the owner's avatars except `keepIds`. Best effort: errors are
   * logged and never fail the caller. Used after a successful upload so each
   * user keeps at most the avatar in their profile plus the newest upload.
   */
  async pruneOwnerAvatars(ownerId: string, keepIds: string[]): Promise<number> {
    const keep = new Set(keepIds.map((k) => k.toLowerCase()));
    let removed = 0;
    try {
      const bucket = this.getBucket();
      const files = await bucket
        .find({ 'metadata.kind': AVATAR_KIND, 'metadata.ownerId': ownerId })
        .toArray();
      for (const file of files) {
        const fileId = String(file._id);
        if (keep.has(fileId.toLowerCase())) continue;
        try {
          await bucket.delete(file._id);
          removed += 1;
        } catch (err) {
          this.logger.warn(
            `Could not delete old avatar ${fileId}: ${(err as Error)?.message ?? err}`,
          );
        }
      }
    } catch (err) {
      this.logger.warn(
        `Avatar cleanup skipped: ${(err as Error)?.message ?? err}`,
      );
    }
    return removed;
  }
}
