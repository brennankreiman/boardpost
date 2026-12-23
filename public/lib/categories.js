/** Sports the API serves (D-7). Launch value only. */
export const SPORTS = Object.freeze(["cycling"]);

const byName = (a, b) => a.localeCompare(b);

/** Event type categories per sport. Each list is always sorted A→Z. */
export const CATEGORIES_BY_SPORT = Object.freeze({
  cycling: Object.freeze(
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
    ].sort(byName)
  ),
});

/** The cycling list, for the current board. */
export const CATEGORIES = CATEGORIES_BY_SPORT.cycling;

export function isKnownSport(sport) {
  return SPORTS.includes(sport);
}

/** A sorted copy of the categories for `sport` (default cycling). An unknown sport has none. */
export function listCategories(sport = "cycling") {
  return isKnownSport(sport) ? [...CATEGORIES_BY_SPORT[sport]] : [];
}
