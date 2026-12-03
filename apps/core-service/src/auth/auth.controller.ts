// src/auth/auth.controller.ts
import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
  Req,
  Get,
  Res,
  Patch,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import {
  Enable2FADto,
  ForgotPasswordDto,
  RefreshTokenDto,
  ResetPassword2FADto,
  ResetPasswordDto,
} from './dto/auth-actions.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import {
  AuthRateLimit,
  AuthRateLimitGuard,
} from './guards/auth-rate-limit.guard';
import { Request } from 'express';
import type { Response } from 'express'; // Import Response từ express
import { AuthGuard } from '@nestjs/passport';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import {
  ensureAvatarUploadDir,
  generateSafeAvatarFilename,
  isAllowedAvatarFile,
  MAX_AVATAR_FILE_SIZE_BYTES,
  verifyUploadedAvatarSignature,
} from './avatar-upload.util';

interface RequestWithUser extends Request {
  user: {
    sub: string;
    email: string;
  };
}

@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  // --- 1. GOOGLE LOGIN ---
  @Get('google')
  @UseGuards(AuthGuard('google'))
  async googleAuth(@Req() req) {}

  @Get('google/callback')
  @UseGuards(AuthGuard('google'))
  async googleAuthRedirect(@Req() req, @Res() res: Response) {
    const { accessToken, refreshToken } =
      await this.authService.signInWithGoogle(req.user);

    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';

    console.log('🚀 Redirecting Google User to:', frontendUrl);

    res.redirect(
      `${frontendUrl}/auth/callback?accessToken=${accessToken}&refreshToken=${refreshToken}`,
    );
  }

  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ limit: 5, windowMs: 15 * 60 * 1000, keyByEmail: true })
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  register(@Body() registerDto: RegisterDto) {
    return this.authService.register(registerDto);
  }

  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ limit: 10, windowMs: 15 * 60 * 1000, keyByEmail: true })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  logout(@Req() req: RequestWithUser) {
    const userId = req.user.sub;
    return this.authService.logout(userId);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Body() body: RefreshTokenDto) {
    return this.authService.refresh(body.userId, body.refreshToken);
  }

  @UseGuards(JwtAuthGuard)
  @Get('profile')
  getProfile(@Req() req: RequestWithUser) {
    const userId = req.user.sub;
    return this.authService.getProfile(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('profile')
  updateProfile(
    @Req() req: RequestWithUser,
    @Body() updateProfileDto: UpdateProfileDto,
  ) {
    const userId = req.user.sub;
    return this.authService.updateProfile(userId, updateProfileDto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('avatar')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_AVATAR_FILE_SIZE_BYTES,
        files: 1,
      },
      storage: diskStorage({
        destination: (_req, _file, callback) => {
          callback(null, ensureAvatarUploadDir());
        },
        filename: (_req, file, callback) => {
          try {
            callback(null, generateSafeAvatarFilename(file.mimetype));
          } catch (err) {
            callback(
              err instanceof Error
                ? err
                : new BadRequestException('Invalid image file'),
              '',
            );
          }
        },
      }),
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
  uploadAvatar(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('File is required');
    }
    verifyUploadedAvatarSignature(file);
    const publicBaseUrl = (
      process.env.PUBLIC_GATEWAY_URL || 'http://localhost:8080'
    ).replace(/\/+$/, '');
    return {
      picture: `${publicBaseUrl}/uploads/avatars/${file.filename}`,
    };
  }

  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ limit: 5, windowMs: 15 * 60 * 1000, keyByEmail: true })
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  forgotPassword(@Body() body: ForgotPasswordDto) {
    if (!body.email) {
      throw new BadRequestException('Vui lòng nhập Email!');
    }
    return this.authService.forgotPassword(body.email);
  }

  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ limit: 5, windowMs: 15 * 60 * 1000, keyByEmail: true })
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  resetPassword(@Body() body: ResetPasswordDto) {
    if (!body.email || !body.newPassword) {
      throw new BadRequestException(
        'Vui lòng điền đầy đủ Email và Mật khẩu mới!',
      );
    }
    return this.authService.resetPassword(
      body.email,
      body.otp,
      body.newPassword,
    );
  }

  // --- 2FA GOOGLE AUTHENTICATOR ENDPOINTS ---
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ limit: 10, windowMs: 15 * 60 * 1000, keyByUserId: true })
  @Post('2fa/generate')
  @HttpCode(HttpStatus.OK)
  generate2FA(@Req() req: RequestWithUser) {
    return this.authService.generate2FA(req.user.sub);
  }

  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ limit: 5, windowMs: 15 * 60 * 1000, keyByUserId: true })
  @Post('2fa/enable')
  @HttpCode(HttpStatus.OK)
  enable2FA(@Req() req: RequestWithUser, @Body() body: Enable2FADto) {
    return this.authService.enable2FA(req.user.sub, body.code);
  }

  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ limit: 5, windowMs: 15 * 60 * 1000, keyByEmail: true })
  @Post('2fa/reset-password')
  @HttpCode(HttpStatus.OK)
  resetPasswordWith2FA(@Body() body: ResetPassword2FADto) {
    if (!body.email || !body.totpCode || !body.newPassword) {
      throw new BadRequestException(
        'Vui lòng điền đầy đủ Email, Mã 2FA và Mật khẩu mới!',
      );
    }
    return this.authService.resetPasswordWith2FA(
      body.email,
      body.totpCode,
      body.newPassword,
    );
  }
}
