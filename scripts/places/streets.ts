/**
 * Street names as crawl keywords. A keyword search returns at most ~200 restaurants, so the
 * crawl needs many distinct keywords; street names taken from the addresses already crawled
 * grow with the data and spread the searches over the whole city.
 */

/** Address parts that start the ward / district / city tail ("P. 10", "Quận 8", "TP. HCM"). */
const ADMIN_PART = /^(p\.|phường|quận|q\.|tp\.|thành phố|huyện|xã|thị trấn)/iu;
/**
 * "142 Ba Đình", "185k Cống Quỳnh", "2 - 6 Bis Điện Biên Phủ", "1237/31 Hoàng Sa",
 * "214/C40 Nguyễn Trãi", "718Bis Kinh Dương Vương" → house number, then the street.
 */
const NUMBERED_STREET = /^(?:số\s+)?\d[\dA-Za-z/]*(?:\s*-\s*\d[\dA-Za-z/]*)?(?:\s+bis)?\s+(.+)$/iu;
/** What follows the number is a building, not a street. */
const NOT_A_STREET =
  /(^|\s)(lô|tầng|chung cư|kiot|kios|block|căn|tòa|toà|tttm|hẻm|ngõ|ngách)(\s|$)/iu;

/**
 * The street of a ShopeeFood address: the first part before the ward/district that is a house
 * number followed by a name ("Tầng 1, 168/4 Bàu Cát 1, P. 12" → "Bàu Cát 1"). Null when no part
 * looks like a street (mall names, apartment blocks, …).
 */
export function extractStreet(address: string): string | null {
  for (const raw of address.normalize('NFC').split(',')) {
    const part = raw.trim().replace(/\s+/g, ' ');
    if (ADMIN_PART.test(part)) break;

    const street = NUMBERED_STREET.exec(part)?.[1]
      ?.replace(/^đường\s+/iu, '')
      .trim();
    if (street && street.length >= 3 && !NOT_A_STREET.test(street)) return street;
  }
  return null;
}
