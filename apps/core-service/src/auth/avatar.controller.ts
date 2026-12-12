import {
  BadRequestException,
  Controller,
  Get,
  Logger,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from './jwt-auth.guard';
import { AuthService } from './auth.service';
import { AvatarStorageService } from './avatar-storage.service';
import {
  buildAvatarUrl,
  extractStoredAvatarId,
  isAllowedAvatarFile,
  MAX_AVATAR_FILE_SIZE_BYTES,
  verifyUploadedAvatarSignature,
} from './avatar-upload.util';

interface RequestWithUser extends Request {
  user: { sub: string; email: string };
}

export function resolvePublicGatewayUrl(): string {
  return (process.env.PUBLIC_GATEWAY_URL || 'http://localhost:8080').replace(
    /\/+$/,
    '',
  );
}

/**
 * Avatar upload and delivery.
 *
 * - `POST /api/v1/auth/avatar` keeps its contract: multipart field `file`,
 *   response `{ picture }`. It does NOT change the user's profile; the client
 *   saves `picture` with `PATCH /auth/profile`, so the current avatar stays
 *   valid if an upload fails.
 * - `GET /api/v1/media/avatars/:id` serves the stored image (public, like the
 *   former static `/uploads/avatars/*` files).
 */
@Controller()
export class AvatarController {
  private readonly logger = new Logger(AvatarController.name);

  constructor(
    private readonly avatarStorage: AvatarStorageService,
    private readonly authService: AuthService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Post('auth/avatar')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_AVATAR_FILE_SIZE_BYTES,
        files: 1,
      },
      storage: memoryStorage(),
      fileFilter: (_req, file, callback) => {
        if (!isAllowedAvatarFile(file.originalname, file.mimetype)) {
          return callback(
            new BadRequestException('Only image files are allowed!'),
            false,
          );
        }
        callback(null, true);
      },
    }),
  )
  async uploadAvatar(
    @UploadedFile() file: Express.Multer.File,
    @Req() req: RequestWithUser,
  ): Promise<{ picture: string }> {
    if (!file || !Buffer.isBuffer(file.buffer)) {
      throw new BadRequestException('File is required');
    }
    const contentType = verifyUploadedAvatarSignature(file);
    const ownerId = String(req.user.sub);

    const stored = await this.avatarStorage.save(
      ownerId,
      file.buffer,
      contentType,
    );

    await this.pruneAfterUpload(ownerId, stored.id);

    return { picture: buildAvatarUrl(resolvePublicGatewayUrl(), stored.id) };
  }

  @Get('media/avatars/:id')
  async getAvatar(@Param('id') id: string, @Res() res: Response) {
    const avatar = await this.avatarStorage.open(id);

    res.status(200);
    res.setHeader('Content-Type', avatar.contentType);
    res.setHeader('Content-Length', String(avatar.length));
    // Ids are never reused and stored files are never modified.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    avatar.stream.once('error', (err) => {
      this.logger.error(
        `Avatar stream ${id} failed: ${err?.message ?? String(err)}`,
      );
      if (!res.headersSent) {
        res.removeHeader('Cache-Control');
        res.status(503).json({
          statusCode: 503,
          message: 'Avatar storage is temporarily unavailable',
        });
      } else {
        res.destroy(err);
      }
    });
    avatar.stream.pipe(res);
  }

  /**
   * Keeps the avatar the profile currently points at and the new upload;
   * removes the owner's older, unused uploads. Skipped if the profile cannot
   * be read, so an avatar in use is never deleted by mistake.
   */
  private async pruneAfterUpload(ownerId: string, newId: string) {
    let currentPicture: string | undefined;
    try {
      const profile = (await this.authService.getProfile(ownerId)) as {
        picture?: string;
      } | null;
      if (!profile) return;
      currentPicture = profile.picture;
    } catch (err) {
      this.logger.warn(
        `Avatar cleanup skipped, profile unavailable: ${(err as Error)?.message ?? err}`,
      );
      return;
    }
    const keep = [newId];
    const currentId = extractStoredAvatarId(currentPicture);
    if (currentId) keep.push(currentId);
    await this.avatarStorage.pruneOwnerAvatars(ownerId, keep);
  }
}
