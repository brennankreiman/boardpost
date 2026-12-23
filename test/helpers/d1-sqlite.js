/**
 * Kept for existing imports: the D1 stand-in is now the shared fake in test/fakes/d1.js
 * (P1-QA-1). New suites should import from "../fakes/d1.js" directly.
 */
export { createD1, hasSqlite } from "../fakes/d1.js";
