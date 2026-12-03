import { describe, expect, it } from 'vitest';

import type { CatalogPlace } from './catalog.js';
import {
  CATALOG_ID_PREFIX,
  SOURCE_CATALOG,
  toCatalogRow,
  toCatalogRows,
} from './catalog-import.js';

const place = (over: Partial<CatalogPlace> = {}): CatalogPlace => ({
  source: 'shopeefood',
  sourceId: '30',
  name: 'Ếch Xanh - Nguyễn Cảnh Chân',
  address: '371D Nguyễn Cảnh Chân, Quận 1, TP. HCM',
  lat: 10.76,
  lng: 106.69,
  rating: 4.74,
  reviewCount: 1000,
  avgPriceVnd: null,
  categories: ['Nhà hàng'],
  cuisines: [],
  photoUrl: 'https://mms.img.susercontent.com/x',
  url: 'https://shopeefood.vn/ho-chi-minh/ech-xanh',
  dietary: [],
  osmId: null,
  ...over,
});

describe('toCatalogRow', () => {
  it('keeps every place and never invents a price', () => {
    const row = toCatalogRow(place({ avgPriceVnd: 80_000 }));
    expect(row.priceLevel).toBeNull();
    expect(row.typicalPriceVnd).toBeNull();
    expect(row.allergenAccommodationTags).toEqual([]);
  });

  it('uses a prefixed id, the catalog source and the ShopeeFood page as menuUrl', () => {
    const row = toCatalogRow(place());
    expect(row.placeId).toBe(`${CATALOG_ID_PREFIX}30`);
    expect(row.metadataSource).toBe(SOURCE_CATALOG);
    expect(row.menuUrl).toBe('https://shopeefood.vn/ho-chi-minh/ech-xanh');
  });

  it('never hot-links the provider photo', () => {
    expect(toCatalogRow(place()).photoUrl).toMatch(/^\/places\/placeholder-[a-z-]+\.svg$/);
  });

  it('clips long text to the column sizes and rounds the rating', () => {
    const row = toCatalogRow(place({ name: 'A'.repeat(200), address: 'B'.repeat(300) }));
    expect(row.name).toHaveLength(120);
    expect(row.address).toHaveLength(255);
    expect(row.rating).toBe(4.7);
  });

  it('keeps a missing rating null and drops a menuUrl that does not fit', () => {
    const row = toCatalogRow(place({ rating: null, url: `https://x.vn/${'a'.repeat(500)}` }));
    expect(row.rating).toBeNull();
    expect(row.menuUrl).toBeNull();
  });

  it('maps cuisines and dietary tags like the curated import, and merges both dietary sources', () => {
    const row = toCatalogRow(
      place({ name: 'Quán Chay Lẩu Nướng', cuisines: ['Món Nhật'], dietary: ['vegetarian'] }),
    );
    expect(row.cuisineTags).toEqual(['JAPANESE', 'BBQ_HOTPOT']);
    expect(row.dietarySupportTags).toEqual(['VEGETARIAN']);
  });

  it('keeps a place whose cuisine cannot be mapped, with no cuisine tags', () => {
    expect(toCatalogRow(place({ cuisines: ['Singapore'] })).cuisineTags).toEqual([]);
  });
});

describe('toCatalogRows', () => {
  it('returns one row per place with unique ids', () => {
    const rows = toCatalogRows([place({ sourceId: '1' }), place({ sourceId: '2' })]);
    expect(new Set(rows.map((r) => r.placeId)).size).toBe(2);
  });
});
