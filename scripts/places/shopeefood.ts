/**
 * Minimal client for the public ShopeeFood web API (gappapi.deliverynow.vn), as used by
 * https://shopeefood.vn in a guest browser session. Endpoints, headers and bodies follow
 * the "Shopee-Foody APIs" Postman collection (workspace ML20CLC-Graduation).
 *
 * Offline data tooling only – the SwipEat server never calls this API.
 */

const BASE_URL = 'https://gappapi.deliverynow.vn/api';

/** Guest-session headers the web app sends; no account or token is needed. */
const HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Foody-Access-Token': '',
  'X-Foody-Api-Version': '1',
  'X-Foody-App-Type': '1004',
  'X-Foody-Client-Id': '',
  'X-Foody-Client-Language': 'vi',
  'X-Foody-Client-Type': '1',
  'X-Foody-Client-Version': '3.0.0',
  Origin: 'https://shopeefood.vn',
  Referer: 'https://shopeefood.vn/',
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
};

/** foody_service 1 = food delivery; other services (marts, flowers, …) are not restaurants. */
export const FOOD_SERVICE_ID = 1;
export const HCM_CITY_ID = 217;
/** `combine_categories` id the web app sends for "all categories". */
export const ALL_CATEGORIES_ID = 1000000;

export interface SearchQuery {
  keyword?: string;
  categoryId?: number;
}

export interface SearchResult {
  restaurantIds: number[];
  /** Matches the API reports; the response is capped, so this can exceed restaurantIds.length. */
  totalItems: number;
}

/** Shape of one `get_infos` entry, limited to the fields the catalog uses. */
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

export class ShopeeFoodClient {
  constructor(
    private readonly delayMs: number,
    private readonly maxAttempts = 4,
  ) {}

  /** POST /delivery/search_global – restaurant ids of one city for a keyword and/or category. */
  async search(query: SearchQuery): Promise<SearchResult> {
    const body = {
      category_group: 1,
      city_id: HCM_CITY_ID,
      delivery_only: false,
      keyword: query.keyword ?? '',
      sort_type: 8,
      full_restaurant_ids: true,
      foody_services: [FOOD_SERVICE_ID],
      combine_categories: [{ code: 1, id: query.categoryId ?? ALL_CATEGORIES_ID }],
    };
    const reply = (await this.post('/delivery/search_global', body)) as {
      search_result?: { foody_service: number; total_items: number; restaurant_ids: number[] }[];
    };
    const food = (reply.search_result ?? []).find((g) => g.foody_service === FOOD_SERVICE_ID);
    return { restaurantIds: food?.restaurant_ids ?? [], totalItems: food?.total_items ?? 0 };
  }

  /** POST /delivery/get_infos – details for a batch of restaurant ids. */
  async getInfos(restaurantIds: number[]): Promise<DeliveryInfo[]> {
    const reply = (await this.post('/delivery/get_infos', { restaurant_ids: restaurantIds })) as {
      delivery_infos?: DeliveryInfo[];
    };
    return reply.delivery_infos ?? [];
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      await sleep(this.delayMs);
      const res = await fetch(`${BASE_URL}${path}`, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const json = (await res.json()) as { result?: string; reply?: unknown };
        if (json.result !== 'success') {
          throw new Error(`${path}: API answered result=${String(json.result)}`);
        }
        return json.reply;
      }
      // 429 and 5xx are transient; anything else is a real error.
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= this.maxAttempts) {
        throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
      }
      await sleep(this.delayMs * 2 ** attempt);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
