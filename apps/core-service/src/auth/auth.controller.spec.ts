import { Test, TestingModule } from '@nestjs/testing';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

describe('AuthController', () => {
  let controller: AuthController;

  const mockAuthService = {
    register: jest.fn(),
    login: jest.fn(),
    logout: jest.fn(),
    refresh: jest.fn(),
    getProfile: jest.fn(),
    updateProfile: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        {
          provide: AuthService,
          useValue: mockAuthService,
        },
      ],
    }).compile();

    controller = module.get<AuthController>(AuthController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('uploadAvatar returns API Gateway URL instead of internal :3001 port', () => {
    const validPngBuffer = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const prev = process.env.PUBLIC_GATEWAY_URL;
    try {
      delete process.env.PUBLIC_GATEWAY_URL;
      const defaultRes = controller.uploadAvatar({
        filename: 'avatar-1.png',
        mimetype: 'image/png',
        size: validPngBuffer.length,
        buffer: validPngBuffer,
      } as any);
      expect(defaultRes.picture).toBe(
        'http://localhost:8080/uploads/avatars/avatar-1.png',
      );

      process.env.PUBLIC_GATEWAY_URL = 'https://api.gastrowise.vn/';
      const customRes = controller.uploadAvatar({
        filename: 'avatar-2.png',
        mimetype: 'image/png',
        size: validPngBuffer.length,
        buffer: validPngBuffer,
      } as any);
      expect(customRes.picture).toBe(
        'https://api.gastrowise.vn/uploads/avatars/avatar-2.png',
      );
    } finally {
      if (prev === undefined) delete process.env.PUBLIC_GATEWAY_URL;
      else process.env.PUBLIC_GATEWAY_URL = prev;
    }
  });
});
