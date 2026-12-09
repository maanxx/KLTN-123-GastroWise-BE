import { Test, TestingModule } from '@nestjs/testing';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { ForbiddenException } from '@nestjs/common';

describe('UsersController (RBAC & Ownership)', () => {
  let controller: UsersController;

  const mockUsersService = {
    create: jest
      .fn()
      .mockImplementation((dto) => Promise.resolve({ _id: 'new_id', ...dto })),
    findAll: jest
      .fn()
      .mockResolvedValue([{ _id: 'user_1', email: 'test1@example.com' }]),
    findOne: jest
      .fn()
      .mockImplementation((id) =>
        Promise.resolve({
          _id: id,
          email: 'test@example.com',
          username: 'testuser',
          password: 'hashed_password_secret',
          hashedRefreshToken: 'refresh_token_secret',
          twoFactorSecret: 'totp_secret_key',
          resetOtp: '123456',
          role: 'user',
          status: 'active',
        }),
      ),
    update: jest
      .fn()
      .mockImplementation((id, dto) => Promise.resolve({ _id: id, ...dto })),
    remove: jest
      .fn()
      .mockResolvedValue({ message: 'User deleted successfully' }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        {
          provide: UsersService,
          useValue: mockUsersService,
        },
      ],
    }).compile();

    controller = module.get<UsersController>(UsersController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('update', () => {
    it('should allow regular user to update their own profile and strip privileged role/status fields', async () => {
      const myId = '64b8f0000000000000000001';
      const req = {
        user: { userId: myId, role: 'user' },
      };
      const dto: any = {
        firstName: 'John',
        role: 'admin', // Malicious attempt to escalate role
        status: 'active',
      };

      await controller.update(req, myId, dto);

      expect(mockUsersService.update).toHaveBeenCalledWith(
        myId,
        expect.not.objectContaining({ role: 'admin' }),
      );
      expect(mockUsersService.update).toHaveBeenCalledWith(
        myId,
        expect.objectContaining({ firstName: 'John' }),
      );
    });

    it('should throw ForbiddenException when regular user attempts to update another user profile', async () => {
      const myId = '64b8f0000000000000000001';
      const otherId = '64b8f0000000000000000099';
      const req = {
        user: { userId: myId, role: 'user' },
      };

      await expect(
        controller.update(req, otherId, { firstName: 'Hacker' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.update(req, otherId, { firstName: 'Hacker' }),
      ).rejects.toThrow('Access Denied: You can only update your own account');
    });

    it('should allow admin with users.manage to update a user profile including role/status', async () => {
      const targetUserId = '64b8f0000000000000000099';
      const req = {
        user: {
          userId: 'admin_id',
          role: 'admin',
          permissions: ['users.manage'],
        },
      };
      const dto: any = {
        role: 'owner',
        status: 'banned',
      };

      const result = await controller.update(req, targetUserId, dto);
      expect(result).toBeDefined();
      expect(mockUsersService.update).toHaveBeenCalledWith(
        targetUserId,
        expect.objectContaining({ role: 'owner', status: 'banned' }),
      );
    });
  });

  describe('findOne (IDOR & Privacy Protection)', () => {
    it('should allow regular user to view their own profile and strip sensitive fields', async () => {
      const myId = '64b8f0000000000000000001';
      const req = {
        user: { userId: myId, role: 'user' },
      };

      const result: any = await controller.findOne(req, myId);

      expect(result).toBeDefined();
      expect(result.id).toBe(myId);
      expect(result.email).toBe('test@example.com');
      // Verify sensitive credentials and tokens are strictly stripped
      expect(result.password).toBeUndefined();
      expect(result.hashedRefreshToken).toBeUndefined();
      expect(result.twoFactorSecret).toBeUndefined();
      expect(result.resetOtp).toBeUndefined();
    });

    it('should throw ForbiddenException when regular user attempts to view another user profile (IDOR prevention)', async () => {
      const myId = '64b8f0000000000000000001';
      const otherId = '64b8f0000000000000000099';
      const req = {
        user: { userId: myId, role: 'user' },
      };

      await expect(controller.findOne(req, otherId)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(controller.findOne(req, otherId)).rejects.toThrow(
        'Access Denied: You can only view your own profile',
      );
    });

    it('should allow admin with users.read to view any user profile and return sanitized safe DTO', async () => {
      const targetUserId = '64b8f0000000000000000099';
      const req = {
        user: {
          userId: 'admin_id',
          role: 'admin',
          permissions: ['users.read'],
        },
      };

      const result: any = await controller.findOne(req, targetUserId);

      expect(result).toBeDefined();
      expect(result.id).toBe(targetUserId);
      expect(result.password).toBeUndefined();
      expect(result.hashedRefreshToken).toBeUndefined();
      expect(result.twoFactorSecret).toBeUndefined();
      expect(result.resetOtp).toBeUndefined();
    });
  });
});
