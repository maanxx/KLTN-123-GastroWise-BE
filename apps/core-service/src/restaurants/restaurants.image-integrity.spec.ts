import * as fs from 'node:fs';
import * as path from 'node:path';
import { HttpService } from '@nestjs/axios';
import { Types } from 'mongoose';
import { RestaurantsService } from './restaurants.service';

// Image integrity: the API must never invent restaurant or dish photos.
// When no real image exists the contract stays `string` and the value is ''.
// Clients already fall back with `value || <ui placeholder>` (see PR notes).

const FABRICATED_IMAGE_HOSTS = /picsum\.photos|images\.unsplash\.com/;

describe('Image integrity (no fabricated placeholder images)', () => {
  const restId = new Types.ObjectId().toHexString();
  const ownerId = new Types.ObjectId().toHexString();
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.INTERNAL_AI_KEY = 'image-integrity-test-only-key-32chars!';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function buildService() {
    const restaurantDoc = {
      _id: new Types.ObjectId(restId),
      ownerId: new Types.ObjectId(ownerId),
      tenQuan: 'Quán Test',
    };
    const restaurantModel: any = {
      findById: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(restaurantDoc),
        }),
      }),
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(restaurantDoc),
        }),
      }),
    };
    const savedPayloads: any[] = [];
    const menuItemModel: any = jest.fn().mockImplementation((payload: any) => ({
      ...payload,
      save: jest.fn().mockImplementation(async () => {
        savedPayloads.push(payload);
        return payload;
      }),
    }));
    const service = new RestaurantsService(
      restaurantModel,
      menuItemModel,
      {} as HttpService,
    );
    return { service, savedPayloads };
  }

  const mapRestaurant = (service: RestaurantsService, doc: any) =>
    (service as any).mapRestaurantToDTO(doc);

  describe('restaurant DTO (avatarUrl / coverImage)', () => {
    const base = { _id: new Types.ObjectId(), tenQuan: 'Quán A' };

    it('returns the real avatarUrl for both fields', () => {
      const { service } = buildService();
      const url = 'https://down-vn.img.susercontent.com/abc@resize_ss576x330';
      const dto = mapRestaurant(service, { ...base, avatarUrl: url });
      expect(dto.avatarUrl).toBe(url);
      expect(dto.coverImage).toBe(url);
    });

    it('keeps the legacy coverImage / cover_image fallbacks for real images', () => {
      const { service } = buildService();
      const a = mapRestaurant(service, {
        ...base,
        coverImage: 'https://res.cloudinary.com/x/cover.jpg',
      });
      expect(a.avatarUrl).toBe('https://res.cloudinary.com/x/cover.jpg');
      expect(a.coverImage).toBe('https://res.cloudinary.com/x/cover.jpg');
      const b = mapRestaurant(service, {
        ...base,
        cover_image: 'https://res.cloudinary.com/x/c2.jpg',
      });
      expect(b.coverImage).toBe('https://res.cloudinary.com/x/c2.jpg');
    });

    it.each([
      ['missing', {}],
      ['undefined', { avatarUrl: undefined }],
      ['null', { avatarUrl: null }],
      ['empty string', { avatarUrl: '' }],
      ['whitespace only', { avatarUrl: '   ' }],
      [
        'all fields empty',
        { avatarUrl: '', coverImage: ' ', cover_image: null },
      ],
    ])(
      'returns "" (not a fabricated URL) when the image is %s',
      (_l, extra) => {
        const { service } = buildService();
        const dto = mapRestaurant(service, { ...base, ...extra });
        expect(dto.avatarUrl).toBe('');
        expect(dto.coverImage).toBe('');
        expect(typeof dto.avatarUrl).toBe('string');
        expect(typeof dto.coverImage).toBe('string');
      },
    );

    it('falls through a blank avatarUrl to a real coverImage', () => {
      const { service } = buildService();
      const dto = mapRestaurant(service, {
        ...base,
        avatarUrl: '  ',
        coverImage: 'https://res.cloudinary.com/x/real.jpg',
      });
      expect(dto.avatarUrl).toBe('https://res.cloudinary.com/x/real.jpg');
    });

    it('does not change the id or other fields', () => {
      const { service } = buildService();
      const dto = mapRestaurant(service, { ...base });
      expect(dto.id).toBe(String(base._id));
      expect(dto._id).toBe(String(base._id));
      expect(dto.tenQuan).toBe('Quán A');
    });
  });

  describe('owner/admin creates a dish without an image', () => {
    it.each([
      ['omitted', {}],
      ['empty string', { image: '' }],
      ['whitespace only', { image: '  ' }],
    ])('stores image "" when the image is %s', async (_l, extra) => {
      const { service, savedPayloads } = buildService();
      await service.createMenuItem(
        restId,
        { name: 'Món mới', price: 50000, ...extra },
        { userId: ownerId, role: 'owner' },
      );
      expect(savedPayloads).toHaveLength(1);
      expect(savedPayloads[0].image).toBe('');
      expect(String(savedPayloads[0].restaurantId)).toBe(restId);
    });

    it('stores the real image URL unchanged', async () => {
      const { service, savedPayloads } = buildService();
      const url = 'https://res.cloudinary.com/x/dish.jpg';
      await service.createMenuItem(
        restId,
        { name: 'Món có ảnh', price: 1000, image: url },
        { userId: ownerId, role: 'owner' },
      );
      expect(savedPayloads[0].image).toBe(url);
      expect(String(savedPayloads[0].restaurantId)).toBe(restId);
    });
  });

  it('restaurants.service.ts contains no hard-coded stock/placeholder photo hosts', () => {
    const src = fs.readFileSync(
      path.join(__dirname, 'restaurants.service.ts'),
      'utf8',
    );
    expect(src).not.toMatch(FABRICATED_IMAGE_HOSTS);
  });
});
