import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AnalysisV2Schema,
  computeMilestoneSchedule,
  normalizeLegacyResult,
} from "../src/schemas/analysisV2.js";
import { AnalysisError } from "../src/services/llm.js";
import { analyzeV2 } from "../src/services/llmV2.js";
import { makeAnalysis } from "./helpers.js";

function loadFixture(name) {
  const url = new URL(`./fixtures/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}

function makeStageGenerator(fixture, overrides = {}) {
  const calls = [];
  const queues = {
    A: overrides.A ? [...overrides.A] : [JSON.stringify(fixture.stageA)],
    B: overrides.B ? [...overrides.B] : [JSON.stringify(fixture.stageB)],
    C: overrides.C ? [...overrides.C] : [JSON.stringify(fixture.stageC)],
  };

  const generate = async (systemPrompt, userPrompt, meta) => {
    calls.push({ stage: meta?.stage, systemPrompt, userPrompt });
    const stageQueue = queues[meta?.stage];
    if (!stageQueue || stageQueue.length === 0) {
      throw new Error(`No scripted response left for stage ${meta?.stage}`);
    }
    const next = stageQueue.shift();
    if (next instanceof Error) throw next;
    return next;
  };

  return { generate, calls };
}

test("all 3 realistic fixtures produce schema-valid v2 results with computed totals", async () => {
  const fixtures = [
    "d2c-hinglish-new.json",
    "healthcare-saas-new.json",
    "crm-change-request.json",
  ];

  for (const filename of fixtures) {
    const fixture = loadFixture(filename);
    const { generate, calls } = makeStageGenerator(fixture);
    const result = await analyzeV2(fixture.sourceText, {
      mode: fixture.mode,
      budget: fixture.budget || null,
      project: fixture.project || null,
      generate,
    });

    assert.equal(result.schemaVersion, 2);
    assert.equal(result.mode, fixture.mode);
    assert.equal(AnalysisV2Schema.safeParse(result).success, true);
    assert.equal(calls.length, 3);
    assert.equal(result.features.requested[0].id, "F-001");
    assert.equal(result.features.suggested[0].id, "S-001");
    assert.equal(result.features.suggested[0].decision, "pending");
    assert.ok(result.milestones.totalDurationDays > 0);
    assert.ok(result.milestones.totalEffortPersonDays > 0);
    assert.match(result.milestones.frontendSummary, /^Frontend work completed in \d+ days$/);
  }
});

test("D2C Hinglish fixture computes parallel milestone schedule and detects missing assets", async () => {
  const fixture = loadFixture("d2c-hinglish-new.json");
  const { generate, calls } = makeStageGenerator(fixture);
  const result = await analyzeV2(fixture.sourceText, {
    mode: fixture.mode,
    budget: fixture.budget,
    generate,
  });

  // Phase 1: 0..3, Phase 2 (depends [1]): 3..9, Phase 3 (depends [2]): 9..19, Phase 4 (depends [2]): 9..21
  // Parallel phases 3 & 4 yield totalDurationDays = 21 (not sum 31) and totalEffortPersonDays = 3+6+(6+5)+(7+8)=35
  assert.equal(result.milestones.totalDurationDays, 21);
  assert.equal(result.milestones.totalEffortPersonDays, 35);
  assert.equal(result.milestones.frontendSummary, "Frontend work completed in 10 days");
  assert.equal(result.assetRequests.length, 3);
  assert.equal(result.assetRequests[0].id, "A-001");
  assert.match(calls[0].systemPrompt, /Hinglish/i);
});

test("CRM change-request fixture classifies existing-feature modifications and impacts", async () => {
  const fixture = loadFixture("crm-change-request.json");
  const { generate, calls } = makeStageGenerator(fixture);
  const result = await analyzeV2(fixture.sourceText, {
    mode: "change_request",
    project: fixture.project,
    generate,
  });

  assert.equal(result.features.requested[0].relation, "extension_of_existing");
  assert.equal(result.features.requested[0].relatedExistingFeatureId, "EF-001");
  assert.equal(result.impactOnExisting.length, 2);
  assert.match(calls[0].userPrompt, /EXISTING_PROJECT_CONTEXT/);
  assert.match(calls[0].userPrompt, /<<<[\s\S]*EF-001/);
});

test("Stage A retries once on invalid JSON or ungrounded quote, and repairs invalid existingFeatureId", async () => {
  const fixture = loadFixture("crm-change-request.json");
  const badRefStageA = structuredClone(fixture.stageA);
  badRefStageA.features.requested[0].relatedExistingFeatureId = "EF-999";

  const { generate, calls } = makeStageGenerator(fixture, {
    A: [JSON.stringify(badRefStageA), JSON.stringify(fixture.stageA)],
  });

  const result = await analyzeV2(fixture.sourceText, {
    mode: "change_request",
    project: fixture.project,
    generate,
  });

  assert.equal(result.features.requested[0].relatedExistingFeatureId, "EF-001");
  assert.equal(calls.filter((c) => c.stage === "A").length, 2);
  const repairCall = calls.filter((c) => c.stage === "A")[1];
  assert.match(repairCall.userPrompt, /unknown existing feature id 'EF-999'/);
});

test("Stage C rejects milestone dependency cycles and emits warning for zero-duration phase", async () => {
  const fixture = loadFixture("healthcare-saas-new.json");

  const cyclicStageC = {
    milestones: {
      phases: [
        { order: 1, name: "Phase 1", durationDays: 5, dependsOn: [2], tasks: [] },
        { order: 2, name: "Phase 2", durationDays: 5, dependsOn: [1], tasks: [] },
      ],
      assumedTeam: [],
    },
  };

  const zeroDurationStageC = structuredClone(fixture.stageC);
  zeroDurationStageC.milestones.phases.push({
    order: 4,
    name: "Post-launch handover",
    durationDays: 0,
    dependsOn: [3],
    deliverables: ["Docs"],
    tasks: [],
  });

  const { generate, calls } = makeStageGenerator(fixture, {
    C: [JSON.stringify(cyclicStageC), JSON.stringify(zeroDurationStageC)],
  });

  const result = await analyzeV2(fixture.sourceText, {
    mode: "new_project",
    budget: fixture.budget,
    generate,
  });

  assert.equal(calls.filter((c) => c.stage === "C").length, 2);
  assert.match(calls.filter((c) => c.stage === "C")[1].userPrompt, /cycle/i);
  assert.ok(result.validationWarnings?.some((w) => /zero duration/i.test(w)));
});

test("429 error propagates immediately without extra retries", async () => {
  const fixture = loadFixture("d2c-hinglish-new.json");
  const rateErr = new AnalysisError("Rate limited", 429);
  const { generate, calls } = makeStageGenerator(fixture, {
    A: [rateErr],
  });

  await assert.rejects(
    () => analyzeV2(fixture.sourceText, { generate }),
    (err) => err instanceof AnalysisError && err.status === 429
  );
  assert.equal(calls.filter((c) => c.stage === "A").length, 1);
});

test("computeMilestoneSchedule throws on dependency cycle and normalizeLegacyResult converts v1", () => {
  assert.throws(
    () =>
      computeMilestoneSchedule({
        phases: [
          { order: 1, name: "A", durationDays: 2, dependsOn: [2] },
          { order: 2, name: "B", durationDays: 3, dependsOn: [1] },
        ],
      }),
    /cycle/i
  );

  const normalized = normalizeLegacyResult(makeAnalysis());
  assert.equal(normalized.schemaVersion, 1);
  assert.equal(normalized.legacyNormalized, true);
  assert.equal(normalized.objectives.primary.statement, "Let users sign in securely");
  assert.equal(normalized.features.requested[0].name, "Login");
  assert.equal(normalized.clarifications[0].question, "Is single sign-on required?");
});
