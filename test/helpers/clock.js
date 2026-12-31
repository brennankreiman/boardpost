import { after, before, mock } from "node:test";

/**
 * A fixed "now" for suites that post submissions. New submissions must not be dated in the past
 * (submissionDateIssues), so a suite whose fixtures use real calendar dates would start failing
 * once those dates pass. Call at the top level of the file.
 */
export const SUBMISSION_NOW = new Date("2027-01-01T12:00:00.000Z");

export function useFixedClock(now = SUBMISSION_NOW) {
  before(() => mock.timers.enable({ apis: ["Date"], now }));
  after(() => mock.timers.reset());
}
