import {
  buildRecordReviewDecisions,
  evaluateRestaurantDataQuality,
  ExistingRestaurantSnapshot,
  foldVietnameseText,
  nameSimilarity,
  RecordReviewDecision,
} from './index';

/** A complete, valid Foody/ShopeeFood record; override fields per test. */
function record(overrides: Record<string, unknown> = {}) {
  return {
    RestaurantID: 5001,
    Name: 'Phở Hòa Pasteur',
    Address: '260C Pasteur, Phường 8, Quận 3, TP. Hồ Chí Minh',
    Latitude: 10.7863,
    Longtitude: 106.6893,
    AvgRating: 8.2,
    TotalReview: 120,
    PriceMin: 60000,
    PriceMax: 90000,
    Cuisines: [{ Name: 'Phở' }],
    Phone: '0283 829 7943',
    ResUrlRewrite: 'pho-hoa-pasteur',
    MicrositeUrl: '/ho-chi-minh/pho-hoa-pasteur',
    PictureModel: { ImageUrl: 'https://images.foody.vn/pho-hoa.jpg' },
    IsActive: true,
    ...overrides,
  };
}

function decide(
  records: Array<Record<string, unknown>>,
  existingDocs: ExistingRestaurantSnapshot[] = [],
): RecordReviewDecision[] {
  const evaluation = evaluateRestaurantDataQuality({ records });
  return buildRecordReviewDecisions({ evaluation, existingDocs }).decisions;
}

function existing(
  overrides: Partial<ExistingRestaurantSnapshot> = {},
): ExistingRestaurantSnapshot {
  return {
    _id: '6750000000000000000000aa',
    externalSource: 'foody_shopeefood',
    externalSourceId: '9999',
    tenQuan: 'Some Other Place',
    diaChi: '1 Other Street, Quận 1',
    location: { type: 'Point', coordinates: [106.7, 10.77] },
    status: 'open',
    ...overrides,
  };
}

describe('M13.3 data-quality record decisions & duplicate detection', () => {
  describe('text helpers', () => {
    it('folds Vietnamese accents and punctuation', () => {
      expect(foldVietnameseText('Phở Đức  Lò-Đúc!')).toBe('pho duc lo duc');
    });

    it('scores accent variants as identical and unrelated names low', () => {
      expect(nameSimilarity('Phở Hòa Pasteur', 'Pho Hoa Pasteur')).toBe(1);
      expect(nameSimilarity('Phở Hòa', 'Phở Hòa (CN2)')).toBeGreaterThanOrEqual(
        0.7,
      );
      expect(nameSimilarity('Phở Hòa', 'Cơm Tấm Ba Ghiền')).toBeLessThan(0.3);
    });
  });

  describe('field validation', () => {
    it('marks a complete record as valid and plans an insert', () => {
      const [d] = decide([record()]);
      expect(d.decision).toBe('valid');
      expect(d.plannedAction).toBe('insert');
      expect(d.reasons).toEqual([]);
      expect(d.duplicateMatches).toEqual([]);
      // The fixture has no opening hours; that is reported but not blocking.
      expect(d.missingOptionalFields).toEqual(['openingHours']);
    });

    it('rejects a record with no name and reports the field', () => {
      const [d] = decide([record({ Name: '   ' })]);
      expect(d.decision).toBe('rejected');
      expect(d.plannedAction).toBe('skip');
      expect(d.reasons).toContain('MISSING_NAME');
      expect(d.fieldIssues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            errorCode: 'MISSING_NAME',
            severity: 'error',
          }),
        ]),
      );
    });

    it('rejects a record with no source ID', () => {
      const [d] = decide([record({ RestaurantID: undefined })]);
      expect(d.decision).toBe('rejected');
      expect(d.reasons).toContain('MISSING_EXTERNAL_ID');
    });

    it('requires review when the address is missing', () => {
      const [d] = decide([record({ Address: '' })]);
      expect(d.decision).toBe('review_required');
      expect(d.reasons).toContain('MISSING_ADDRESS');
    });

    it.each([
      ['non-numeric', { Latitude: 'abc', Longtitude: '106.7' }],
      ['out of range', { Latitude: 200, Longtitude: 106.7 }],
      ['zero island', { Latitude: 0, Longtitude: 0 }],
      ['missing', { Latitude: undefined, Longtitude: undefined }],
    ])('requires review for %s coordinates', (_label, coords) => {
      const [d] = decide([record(coords)]);
      expect(d.decision).toBe('review_required');
      expect(d.reasons).toContain('INVALID_OR_MISSING_COORDINATES');
      expect(d.fieldIssues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'Latitude/Longtitude' }),
        ]),
      );
    });

    it.each([
      ['negative', { PriceMin: -5000, PriceMax: 50000 }],
      ['min above max', { PriceMin: 90000, PriceMax: 30000 }],
      ['non-numeric', { PriceMin: 'rẻ', PriceMax: undefined }],
      [
        'text without an amount',
        { PriceMin: undefined, PriceMax: undefined, giaCa: 'Liên hệ' },
      ],
    ])('flags a %s price, clears it and requires review', (_label, price) => {
      const evaluation = evaluateRestaurantDataQuality({
        records: [record(price)],
      });
      expect(evaluation.validatedCandidates[0].giaCa).toBe('');
      expect(evaluation.report.invalidFieldCounts['PriceMin/PriceMax']).toBe(1);
      const [d] = buildRecordReviewDecisions({
        evaluation,
        existingDocs: [],
      }).decisions;
      expect(d.decision).toBe('review_required');
      expect(d.reasons).toContain('INVALID_PRICE_RANGE');
      expect(d.missingOptionalFields).toContain('price');
    });

    it('keeps a valid record valid when only optional fields (price, image) are missing', () => {
      const [d] = decide([
        record({
          PriceMin: undefined,
          PriceMax: undefined,
          PictureModel: undefined,
        }),
      ]);
      expect(d.decision).toBe('valid');
      expect(d.missingOptionalFields).toEqual(
        expect.arrayContaining(['price', 'image']),
      );
    });

    it('requires review for an inactive upstream record', () => {
      const [d] = decide([record({ IsActive: false })]);
      expect(d.decision).toBe('review_required');
      expect(d.reasons.length).toBeGreaterThan(0);
    });
  });

  describe('exact duplicates', () => {
    it('rejects a repeat of an earlier record in the same batch and points at it', () => {
      const decisions = decide([
        record(),
        record({ RestaurantID: 5002 }), // same slug, URL and name+address
      ]);
      expect(decisions[0].decision).toBe('valid');
      expect(decisions[1].decision).toBe('rejected');
      expect(decisions[1].reasons).toEqual(['DUPLICATE_IN_BATCH']);
      expect(decisions[1].duplicateMatches[0]).toMatchObject({
        certainty: 'exact',
        scope: 'intra_batch',
        matchedRecordIndex: 0,
        matchedBy: ['slug'],
      });
    });

    it('treats a re-import of the same source ID as a valid update', () => {
      const [d] = decide(
        [record()],
        [existing({ externalSourceId: '5001', tenQuan: 'Phở Hòa Pasteur' })],
      );
      expect(d.decision).toBe('valid');
      expect(d.plannedAction).toBe('update');
      expect(d.duplicateMatches[0]).toMatchObject({
        certainty: 'exact',
        scope: 'existing_db',
        matchedDocId: '6750000000000000000000aa',
      });
      expect(d.duplicateMatches[0].matchedBy).toContain('external_id');
    });

    it('requires review when an existing restaurant has the same name and address under another ID', () => {
      const [d] = decide(
        [record()],
        [
          existing({
            externalSource: 'manual',
            externalSourceId: undefined,
            tenQuan: 'Phở Hòa Pasteur',
            diaChi: '260C Pasteur, Phường 8, Quận 3, TP. Hồ Chí Minh',
          }),
        ],
      );
      expect(d.decision).toBe('review_required');
      expect(d.reasons).toContain('EXACT_DUPLICATE_EXISTING');
      expect(d.duplicateMatches[0].matchedBy).toEqual(['name_address']);
    });
  });

  describe('suspected duplicates', () => {
    it('flags a similar name within the radius as suspected, with distance and similarity', () => {
      const [d] = decide(
        [record()],
        [
          existing({
            tenQuan: 'Pho Hoa Pasteur (CN2)',
            diaChi: '260 Pasteur, Q3',
            location: { type: 'Point', coordinates: [106.6895, 10.7864] },
          }),
        ],
      );
      expect(d.decision).toBe('review_required');
      expect(d.reasons).toContain('SUSPECTED_DUPLICATE');
      const match = d.duplicateMatches[0];
      expect(match.certainty).toBe('suspected');
      expect(match.matchedBy).toContain('similar_name_nearby');
      expect(match.distanceMeters).toBeLessThan(150);
      expect(match.nameSimilarity).toBeGreaterThanOrEqual(0.7);
    });

    it('does not flag the same name 5 km away', () => {
      const [d] = decide(
        [record()],
        [
          existing({
            tenQuan: 'Phở Hòa Pasteur',
            diaChi: 'Another branch',
            location: { type: 'Point', coordinates: [106.735, 10.7863] },
          }),
        ],
      );
      expect(d.decision).toBe('valid');
      expect(d.duplicateMatches).toEqual([]);
    });

    it('does not flag a different restaurant next door', () => {
      const [d] = decide(
        [record()],
        [
          existing({
            tenQuan: 'Cơm Tấm Ba Ghiền',
            location: { type: 'Point', coordinates: [106.6894, 10.7863] },
          }),
        ],
      );
      expect(d.decision).toBe('valid');
    });

    it('flags a shared phone number even with a different name', () => {
      const [d] = decide(
        [record()],
        [existing({ tenQuan: 'Quán Mới', contactPhone: '+84 28 3829 7943' })],
      );
      expect(d.decision).toBe('review_required');
      expect(d.duplicateMatches[0].matchedBy).toContain('same_phone');
    });

    it('flags an accent-only variant of name and address', () => {
      const [d] = decide(
        [record()],
        [
          existing({
            tenQuan: 'Pho Hoa Pasteur',
            diaChi: '260C Pasteur, Phuong 8, Quan 3, TP. Ho Chi Minh',
            location: null,
          }),
        ],
      );
      expect(d.duplicateMatches[0]).toMatchObject({ certainty: 'suspected' });
      expect(d.duplicateMatches[0].matchedBy).toContain(
        'accent_insensitive_name_address',
      );
    });

    it('flags near-duplicates inside the same batch against the earlier record', () => {
      const decisions = decide([
        record(),
        record({
          RestaurantID: 5003,
          Name: 'Phở Hòa Pasteur - Chi nhánh 2',
          Address: '262 Pasteur, Quận 3',
          ResUrlRewrite: 'pho-hoa-pasteur-cn2',
          MicrositeUrl: '/ho-chi-minh/pho-hoa-pasteur-cn2',
          Phone: '0909 000 111',
          Latitude: 10.7864,
          Longtitude: 106.6894,
        }),
      ]);
      expect(decisions[0].decision).toBe('valid');
      expect(decisions[1].decision).toBe('review_required');
      expect(decisions[1].duplicateMatches[0]).toMatchObject({
        certainty: 'suspected',
        scope: 'intra_batch',
        matchedRecordIndex: 0,
      });
    });
  });

  it('summarises decisions and feeds duplicate entries back into the report', () => {
    const evaluation = evaluateRestaurantDataQuality({
      records: [
        record(),
        record({ RestaurantID: 5002 }),
        record({ RestaurantID: 7000, Name: '' }),
        record({
          RestaurantID: 7001,
          Name: 'Bún Bò Huế O Xuân',
          ResUrlRewrite: 'bun-bo',
          MicrositeUrl: '/bun-bo',
          Phone: '0909 222 333',
          Latitude: 'x',
        }),
      ],
    });
    const result = buildRecordReviewDecisions({ evaluation, existingDocs: [] });
    expect(result.decisions).toHaveLength(4);
    expect(result.summary).toEqual({
      valid: 1,
      reviewRequired: 1,
      rejected: 2,
      exactDuplicates: 1,
      suspectedDuplicates: 0,
    });
  });
});
