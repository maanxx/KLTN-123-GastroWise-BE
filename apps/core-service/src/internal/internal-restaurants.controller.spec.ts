import { NotFoundException } from '@nestjs/common';
import { InternalRestaurantsController } from './internal-restaurants.controller';
import { PUBLIC_RESTAURANT_VISIBILITY_FILTER } from '../restaurants/restaurant-visibility';

/**
 * [M13.3] The internal endpoints feed planning-service (itinerary generation
 * and "add stop"). Only publicly listed restaurants may reach the scheduler.
 */
describe('InternalRestaurantsController (M13.3 planning visibility)', () => {
  const openDoc = {
    _id: 'r-open',
    tenQuan: 'Phở Mở Cửa',
    status: 'open',
    location: { type: 'Point', coordinates: [106.7, 10.77] },
  };

  function buildController(docs: Record<string, any>[] = [openDoc]) {
    const chain = (result: unknown) => ({
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(result),
    });
    const model = {
      find: jest.fn<ReturnType<typeof chain>, [Record<string, any>]>(() =>
        chain(docs),
      ),
      findById: jest.fn((id: string) =>
        chain(docs.find((d) => d._id === id) ?? null),
      ),
    };
    const controller = new InternalRestaurantsController(
      model as unknown as ConstructorParameters<
        typeof InternalRestaurantsController
      >[0],
    );
    const filterAt = (index: number): Record<string, any> =>
      model.find.mock.calls[index][0];
    const lastFilter = () => filterAt(model.find.mock.calls.length - 1);
    return { controller, model, filterAt, lastFilter };
  }

  function expectPublicRule(filter: Record<string, unknown>) {
    expect(filter).toEqual(
      expect.objectContaining(PUBLIC_RESTAURANT_VISIBILITY_FILTER),
    );
    expect(filter).not.toHaveProperty('$and');
  }

  describe('GET /internal/restaurants/candidates', () => {
    it('applies the public visibility rule without filters', async () => {
      const { controller, model, lastFilter } = buildController();
      const result = await controller.getCandidates();
      expect(model.find).toHaveBeenCalledTimes(1);
      expectPublicRule(lastFilter());
      expect(result.total).toBe(1);
    });

    it('keeps the tag filter alongside the visibility rule', async () => {
      const { controller, lastFilter } = buildController();
      await controller.getCandidates('phở');
      const filter = lastFilter();
      expectPublicRule(filter);
      expect(filter.tags).toEqual({ $regex: 'phở', $options: 'i' });
    });

    it('keeps the visibility rule top-level next to $near for spatial queries', async () => {
      const { controller, lastFilter } = buildController();
      await controller.getCandidates(['bún'], 10.77, 106.7, 5, 10);
      const filter = lastFilter();
      expectPublicRule(filter);
      const location = filter.location as { $near: { $maxDistance: number } };
      expect(location.$near.$maxDistance).toBe(5000);
      expect(filter.tags).toBeDefined();
    });

    it('builds a fresh filter per request (no shared nested objects)', async () => {
      const { controller, filterAt } = buildController();
      await controller.getCandidates();
      await controller.getCandidates();
      expect(filterAt(0).status).not.toBe(filterAt(1).status);
    });
  });

  describe('GET /internal/restaurants/:id', () => {
    const hidden: Array<[string, Record<string, unknown>]> = [
      ['closed', { status: 'closed' }],
      ['pending', { status: 'pending', requiresManualReview: true }],
      [
        'open but flagged for review',
        { status: 'open', requiresManualReview: true },
      ],
      ['rejected by an admin', { status: 'closed', reviewStatus: 'rejected' }],
      [
        'open but marked rejected',
        { status: 'open', reviewStatus: 'rejected' },
      ],
    ];

    it.each(hidden)(
      'returns 404 for a %s restaurant',
      async (_label, extra) => {
        const doc = { ...openDoc, _id: 'r-hidden', ...extra };
        const { controller } = buildController([doc]);
        await expect(controller.getById('r-hidden')).rejects.toBeInstanceOf(
          NotFoundException,
        );
      },
    );

    it('returns an open restaurant', async () => {
      const { controller } = buildController();
      const dto = await controller.getById('r-open');
      expect(dto.restaurant_id).toBe('r-open');
      expect(dto.name).toBe('Phở Mở Cửa');
    });

    it('returns an approved restaurant and a legacy one without status', async () => {
      const approved = {
        ...openDoc,
        _id: 'r-approved',
        reviewStatus: 'approved',
      };
      const legacy = { _id: 'r-legacy', tenQuan: 'Quán Cũ' };
      const { controller } = buildController([approved, legacy]);
      await expect(controller.getById('r-approved')).resolves.toMatchObject({
        restaurant_id: 'r-approved',
      });
      await expect(controller.getById('r-legacy')).resolves.toMatchObject({
        restaurant_id: 'r-legacy',
      });
    });

    it('still returns 404 for an unknown id', async () => {
      const { controller } = buildController([]);
      await expect(controller.getById('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
