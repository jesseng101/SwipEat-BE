/**
 * Shapes of the ShopeeFood web API responses the crawler reads. The crawler never calls the
 * API itself: requests carry anti-bot signatures that only shopeefood.vn's own client adds, so
 * the crawler drives the site in a browser and records the responses the site receives.
 */

/** Ho Chi Minh City listing path on shopeefood.vn. */
export const HCM_SEARCH_URL = 'https://shopeefood.vn/ho-chi-minh/danh-sach-dia-diem-giao-tan-noi';

/** POST /api/delivery/search_global → reply.search_result[] */
export interface SearchGroup {
  foody_service: number;
  total_items: number;
  restaurant_ids: number[];
}

/** One `get_infos` entry (POST /api/delivery/get_infos → reply.delivery_infos[]), limited to the fields the catalog uses. */
export interface DeliveryInfo {
  restaurant_id: number;
  delivery_id: number;
  foody_service_id: number;
  name: string;
  address: string;
  url: string;
  position?: { latitude?: number; longitude?: number; is_verified?: boolean };
  rating?: { avg?: number; total_review?: number };
  price_range?: { resource_args?: string[] };
  categories?: string[];
  cuisines?: string[];
  photos?: { width: number; value: string }[];
}
