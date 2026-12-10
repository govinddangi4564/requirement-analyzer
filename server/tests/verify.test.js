import { test } from "node:test";
import assert from "node:assert/strict";
import { findUngroundedFeatures } from "../src/services/verify.js";
import { makeAnalysis } from "./helpers.js";

const SOURCE = "Users must log in with email and password.\nAdmins can export reports.";

test("grounded quote passes", () => {
  assert.deepEqual(findUngroundedFeatures(makeAnalysis(), SOURCE), []);
});

test("quote matches across whitespace and case", () => {
  const analysis = makeAnalysis("users   MUST log\nin with email and password.");
  assert.deepEqual(findUngroundedFeatures(analysis, SOURCE), []);
});

test("invented quote is flagged", () => {
  const problems = findUngroundedFeatures(makeAnalysis("Users can pay with cryptocurrency."), SOURCE);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Login/);
});

test("empty quote is flagged", () => {
  const problems = findUngroundedFeatures(makeAnalysis("   "), SOURCE);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /empty/);
});

import {
  validateExistingFeatureReferences,
  validateMilestones,
} from "../src/services/verify.js";

test("validateExistingFeatureReferences flags missing or unknown existing feature IDs", () => {
  const errors = validateExistingFeatureReferences(
    {
      features: {
        requested: [
          {
            name: "Cart Discount",
            relation: "extension_of_existing",
            relatedExistingFeatureId: "EF-404",
          },
          {
            name: "Checkout",
            relation: "modification",
            relatedExistingFeatureId: null,
          },
        ],
        existing: [],
      },
      impactOnExisting: [{ existingFeatureId: "EF-999", impact: "Breaks", risk: "high" }],
    },
    [{ featureId: "EF-001", name: "Cart" }]
  );
  assert.equal(errors.length, 3);
});

test("validateMilestones flags invalid dependencies, cycles, and warns on zero duration", () => {
  const res = validateMilestones([
    { order: 1, name: "Discovery", durationDays: 0, dependsOn: [99] },
    { order: 2, name: "Dev", durationDays: 5, dependsOn: [3] },
    { order: 3, name: "QA", durationDays: 3, dependsOn: [2] },
  ]);
  assert.ok(res.errors.some((e) => /missing phase order 99/.test(e)));
  assert.ok(res.errors.some((e) => /cycle/.test(e)));
  assert.ok(res.warnings.some((w) => /zero duration/.test(w)));
});
