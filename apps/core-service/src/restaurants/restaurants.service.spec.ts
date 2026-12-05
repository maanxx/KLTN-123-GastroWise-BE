import { Test, TestingModule } from '@nestjs/testing';
import { RestaurantsService } from './restaurants.service';
import { getModelToken } from '@nestjs/mongoose';
import { Restaurant } from './schemas/restaurant.schema';
import { MenuItem } from './schemas/menu-item.schema';
import { HttpService } from '@nestjs/axios';
import { of } from 'rxjs';
import { BadRequestException, NotFoundException } from '@nestjs/common';

describe('RestaurantsService', () => {
  let service: RestaurantsService;
  let httpService: HttpService;
  let restaurantModel: any;

  const mockRestaurant = {
    _id: 'rest_id_1',
    tenQuan: 'Phở Ngon',
    diemTrungBinh: 9.5,
    gioMoCua: '06:00 - 22:00',
  };

  // Mock chuỗi hàm của Mongoose (find -> sort -> skip -> limit -> exec)
  const mockQuery = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([mockRestaurant]),
  };

  const mockRestaurantModel = {
    find: jest.fn(() => mockQuery),
    findById: jest.fn(),
    findOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(null) })),
    countDocuments: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(10) }),
  };

  const mockHttpService = {
    post: jest.fn(),
  };

  beforeEach(async () => {
    process.env.INTERNAL_AI_KEY = 'test_internal_key_32_characters';
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RestaurantsService,
        {
          provide: getModelToken(Restaurant.name),
          useValue: mockRestaurantModel,
        },
        {
          provide: getModelToken(MenuItem.name),
          useValue: {},
        },
        { provide: HttpService, useValue: mockHttpService },
      ],
    }).compile();

    service = module.get<RestaurantsService>(RestaurantsService);
    httpService = module.get<HttpService>(HttpService);
    restaurantModel = module.get(getModelToken(Restaurant.name));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // --- TEST FIND ONE ---
  describe('findOne', () => {
    it('should return a restaurant if found by ObjectId', async () => {
      const validId = '507f1f77bcf86cd799439011';
      mockRestaurantModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(mockRestaurant),
      });
      const result: any = await service.findOne(validId);
      expect(result.id).toBe(mockRestaurant._id);
      expect(result.name).toBe(mockRestaurant.tenQuan);
    });

    it('should throw NotFoundException if not found', async () => {
      const validId = '507f1f77bcf86cd799439011';
      mockRestaurantModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });
      mockRestaurantModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });
      await expect(service.findOne(validId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // --- TEST FIND ALL (Quan trọng) ---
  describe('findAll', () => {
    it('should return paginated data', async () => {
      const result = await service.findAll(1, 10);

      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe(mockRestaurant._id);
      expect(result.total).toBe(10);
      expect(restaurantModel.find).toHaveBeenCalled();
      expect(mockQuery.skip).toHaveBeenCalledWith(0);
      expect(mockQuery.limit).toHaveBeenCalledWith(10);
    });
  });

  // --- TEST SEARCH BY IMAGE ---
  describe('searchByImage', () => {
    it('should process image and return sorted restaurants', async () => {
      const mockFile = {
        buffer: Buffer.from('fake-image'),
        originalname: 'pho.jpg',
        mimetype: 'image/jpeg',
      } as Express.Multer.File;

      // Mock AI response
      const aiResponse = {
        data: { food_name: 'Pho' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {},
      };
      mockHttpService.post.mockReturnValue(of(aiResponse));

      // Spy findAll để trả về danh sách giả định
      jest.spyOn(service, 'findAll').mockResolvedValue({
        data: [
          { _id: '1', tenQuan: 'Phở Dở', diemTrungBinh: 5.0 },
          { _id: '2', tenQuan: 'Phở Xịn', diemTrungBinh: 9.0 },
        ],
        total: 2,
        currentPage: 1,
        totalPages: 1,
        sortBy: '',
        order: '',
      });

      const result = await service.searchByImage(mockFile);

      expect(httpService.post).toHaveBeenCalled();
      // Kiểm tra logic sort lại (quán điểm cao lên đầu)
      expect(result.data[0].tenQuan).toBe('Phở Xịn');
      expect(result.detectedFood).toBe('Pho');
    });

    it('should reject a request without an image with 400 instead of a 2xx error body', async () => {
      await expect(service.searchByImage(null as any)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  // --- TEST CHAT WITH AI ---
  describe('chatWithAI', () => {
    it('should return reply and results', async () => {
      mockHttpService.post.mockReturnValue(
        of({
          data: {
            reply: 'Gợi ý các quán phở ngon',
            results: [{ id: 'rest_id_1' }],
          },
        }),
      );
      mockRestaurantModel.find.mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([mockRestaurant]),
        }),
      });

      const result = await service.chatWithAI('Tìm quán phở');
      expect(result.results.length).toBeGreaterThan(0);
      expect(result.reply).toBeTruthy();
    });
  });
});
