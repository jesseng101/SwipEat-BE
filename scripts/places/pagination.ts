/**
 * Runs inside the shopeefood.vn page (passed to page.evaluateHandle), so it must not reference
 * anything outside its own body – and must not declare named inner functions: tsx compiles with
 * esbuild's keepNames, which wraps them in a `__name(…)` helper that does not exist in the page.
 *
 * The pagination is a row of at least three consecutive page numbers below the result list. The
 * entry for `pageNumber` is the last element on the page whose text is exactly that number and
 * whose row (grandparent) holds such a run – digits elsewhere (cards, badges) do not qualify, and
 * a stray run above the list loses to the real pagination below it.
 */
export function findPageEntry(pageNumber: number): Element | null {
  const numberLeaves = [...document.querySelectorAll('body *')].filter(
    (el) => el.children.length === 0 && /^\d+$/.test(el.textContent?.trim() ?? ''),
  );
  const candidates = numberLeaves.filter((el) => {
    if (Number(el.textContent?.trim()) !== pageNumber) return false;
    const row = el.parentElement?.parentElement;
    if (!row) return false;
    const numbers = numberLeaves
      .filter((leaf) => row.contains(leaf))
      .map((leaf) => Number(leaf.textContent?.trim()))
      .sort((a, b) => a - b);
    return numbers.length >= 3 && numbers.every((n, i) => i === 0 || n === numbers[i - 1]! + 1);
  });
  return candidates.at(-1) ?? null;
}
