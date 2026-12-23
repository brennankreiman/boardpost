import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CATEGORIES, CATEGORIES_BY_SPORT, SPORTS, isKnownSport, listCategories } from "../public/lib/categories.js";

describe("CATEGORIES", () => {
  it("is sorted alphabetically A→Z", () => {
    const sorted = [...CATEGORIES].sort((a, b) => a.localeCompare(b));
    assert.deepEqual([...CATEGORIES], sorted);
  });

  it("listCategories returns a sorted copy", () => {
    const listed = listCategories();
    assert.deepEqual(
      listed,
      [...listed].sort((a, b) => a.localeCompare(b))
    );
  });
});

describe("CATEGORIES_BY_SPORT", () => {
  it("has a sorted A→Z list for every sport, and CATEGORIES is the cycling list", () => {
    assert.deepEqual(Object.keys(CATEGORIES_BY_SPORT), [...SPORTS]);
    for (const sport of SPORTS) {
      const list = [...CATEGORIES_BY_SPORT[sport]];
      assert.deepEqual(list, [...list].sort((a, b) => a.localeCompare(b)), sport);
    }
    assert.equal(CATEGORIES, CATEGORIES_BY_SPORT.cycling);
  });

  it("listCategories(sport) defaults to cycling and is empty for an unknown sport", () => {
    assert.deepEqual(listCategories(), [...CATEGORIES]);
    assert.deepEqual(listCategories("cycling"), [...CATEGORIES]);
    assert.deepEqual(listCategories("curling"), []);
    assert.deepEqual(listCategories("constructor"), []);
    assert.equal(isKnownSport("Cycling"), false);
  });
});
