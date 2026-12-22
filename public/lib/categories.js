/** Event type categories. Always keep alphabetically sorted (A→Z). */
export const CATEGORIES = Object.freeze(
  [
    "Alleycat",
    "Charity",
    "Cycle Messenger",
    "Cyclocross",
    "Gravel",
    "MTB",
    "Other",
    "Road",
    "Track",
  ].slice().sort((a, b) => a.localeCompare(b))
);

export function listCategories() {
  return [...CATEGORIES];
}

/** Sports the API serves (D-7). Launch value only; per-sport category lists come with P1-API-4. */
export const SPORTS = Object.freeze(["cycling"]);

export function isKnownSport(sport) {
  return SPORTS.includes(sport);
}
