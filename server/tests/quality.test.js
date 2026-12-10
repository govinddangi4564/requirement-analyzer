import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import {
  analyzeRequirementQuality,
  buildTraceabilityMatrix,
  computeCompletenessChecklist,
  detectAmbiguities,
  detectConflictsAndDuplicates,
} from "../src/services/quality.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  scripted,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

function makeSampleBrief() {
  return {
    schemaVersion: 2,
    mode: "new_project",
    summary: "Online e-commerce store with authentication, role permissions, and order catalog.",
    objectives: {
      primary: {
        statement: "Launch fast storefront MVP.",
        successMetrics: ["< 300ms response"],
        source: "client_stated",
      },
      secondary: [],
    },
    features: {
      requested: [
        {
          id: "F-001",
          name: "User Login & Password Auth",
          description: "Provide a user-friendly and fast login page.",
          priority: "Must",
          sourceQuote: "We need fast and user-friendly login etc.",
          relation: "new",
          relatedExistingFeatureId: null,
        },
        {
          id: "F-002",
          name: "User Login & Password Auth Portal",
          description: "Provide login page for customer users.",
          priority: "Must",
          sourceQuote: "Customers login to portal.",
          relation: "new",
          relatedExistingFeatureId: null,
        },
        {
          id: "F-003",
          name: "Social OAuth Sign In",
          description: "Allow OAuth login flow.",
          priority: "Won't",
          sourceQuote: "No social OAuth needed.",
          relation: "new",
          relatedExistingFeatureId: null,
        },
        {
          id: "F-004",
          name: "Social OAuth Sign In Buttons",
          description: "Allow OAuth login flow with Google.",
          priority: "Must",
          sourceQuote: "Add Google OAuth login flow.",
          relation: "new",
          relatedExistingFeatureId: null,
        },
      ],
      existing: [],
      suggested: [],
    },
    technicalRequirements: [
      {
        category: "security",
        requirement: "System must be secure with JWT authentication.",
        rationale: "Protect users",
        priority: "Must",
        source: "client_stated",
      },
      {
        category: "performance",
        requirement: "Database caching via Redis.",
        rationale: "Low latency",
        priority: "Should",
        source: "inferred",
      },
    ],
    stack: [{ layer: "frontend", choice: "React", reason: "SPA" }],
    milestones: {
      phases: [
        {
          order: 1,
          name: "Auth & Login Build",
          description: "Deliver F-001",
          durationDays: 5,
          tasks: [{ title: "Implement login F-001", effortPersonDays: 5 }],
        },
      ],
    },
    clarifications: [],
  };
}

async function withServer(appOptions, run) {
  const models = appOptions.models || createMemoryModels();
  const app = createApp({
    models,
    rateLimits: { disabled: true },
    ...appOptions,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await run({ base, models });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function registerUser(base, { name, email, workspaceName }) {
  const res = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password: "Password123", workspaceName }),
  });
  return { cookies: formatCookieHeader(extractCookies(res).jar), data: await res.json() };
}

test("R5 deterministic ambiguity, conflict, duplicate, completeness score, and traceability rules work accurately", () => {
  const brief = makeSampleBrief();

  const ambiguities = detectAmbiguities(brief);
  const vagueTerms = new Set(ambiguities.map((a) => a.vagueTerm));
  assert.equal(vagueTerms.has("fast"), true);
  assert.equal(vagueTerms.has("user-friendly"), true);
  assert.equal(vagueTerms.has("etc."), true);
  assert.equal(vagueTerms.has("secure"), true);

  const conflicts = detectConflictsAndDuplicates(brief);
  assert.equal(conflicts.some((c) => c.type === "duplicate"), true);
  assert.equal(conflicts.some((c) => c.type === "conflict"), true);

  // Completeness score reproducibility across repeated invocations
  const c1 = computeCompletenessChecklist(brief, "ecommerce");
  const c2 = computeCompletenessChecklist(brief, "ecommerce");
  assert.deepEqual(c1, c2);
  assert.equal(c1.projectType, "ecommerce");
  assert.equal(c1.areas.find((a) => a.key === "authentication").covered, true);
  assert.equal(c1.areas.find((a) => a.key === "payments").covered, false);

  // Traceability detects missing phases, stories, and tests
  const backlog = {
    epics: [
      {
        id: "EP-1",
        stories: [
          { id: "US-1", title: "Customer login", linkedFeatureId: "F-001", linkedPhaseOrder: 1, storyPoints: 3 },
        ],
      },
    ],
  };
  const testCases = [{ id: "TC-001", featureId: "F-001", category: "functional", title: "Login ok" }];
  const matrix = buildTraceabilityMatrix(brief, backlog, testCases);
  const f1 = matrix.find((r) => r.featureId === "F-001");
  const f2 = matrix.find((r) => r.featureId === "F-002");
  const f4 = matrix.find((r) => r.featureId === "F-004");
  assert.deepEqual(f1.gaps, []);
  assert.equal(f2.gaps.includes("feature_no_story"), true);
  assert.equal(f4.gaps.includes("no_test_case"), true);
});

test("R5 HTTP quality analysis persists across versions: ignored findings stay ignored on v2", async () => {
  await withServer({ featureFlags: { FEATURE_QUALITY: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "qoff@r5.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/projects/507f1f77bcf86cd799439011/versions/507f1f77bcf86cd799439012/quality`, {
      headers: { Cookie: cookies },
    });
    assert.equal(res.status, 404);
  });

  const aiMockPayload = JSON.stringify({
    rewrites: [{ findingKey: "ambiguity:f_001:fast", suggestedRewrite: "Login p95 < 250ms." }],
    additionalConflicts: [],
    testCases: [
      {
        featureId: "F-001",
        category: "functional",
        title: "Valid login",
        steps: "Enter valid credentials",
        expectedResult: "Redirect to dashboard",
      },
      {
        featureId: "F-001",
        category: "negative",
        title: "Invalid password rejected",
        steps: "Submit wrong password",
        expectedResult: "401 error shown",
      },
    ],
  });

  await withServer(
    {
      services: {
        analyzeQuality: async (opts) =>
          analyzeRequirementQuality({
            ...opts,
            generate: scripted([aiMockPayload]).generate,
          }),
      },
    },
    async ({ base, models }) => {
      const wsA = await registerUser(base, {
        name: "Admin A",
        email: "admina@r5.test",
        workspaceName: "Alpha",
      });
      const wsB = await registerUser(base, {
        name: "Admin B",
        email: "adminb@r5.test",
        workspaceName: "Beta",
      });

      const proj = await models.Project.create({
        workspaceId: wsA.data.user.workspaceId,
        name: "QualApp",
        createdBy: wsA.data.user.id,
        status: "active",
      });
      const ver1 = await models.ProjectVersion.create({
        workspaceId: wsA.data.user.workspaceId,
        projectId: proj._id,
        versionNumber: 1,
        schemaVersion: 2,
        mode: "new_project",
        sourceText: "Need fast login.",
        result: makeSampleBrief(),
      });
      const ver2 = await models.ProjectVersion.create({
        workspaceId: wsA.data.user.workspaceId,
        projectId: proj._id,
        versionNumber: 2,
        schemaVersion: 2,
        mode: "change_request",
        sourceText: "Need fast login v2.",
        result: makeSampleBrief(),
      });

      // Analyze v1
      const scan1Res = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver1._id}/quality/analyze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
          body: JSON.stringify({ projectType: "saas", useAi: true }),
        }
      );
      assert.equal(scan1Res.status, 201);
      const q1 = (await scan1Res.json()).quality;
      assert.ok(q1.ambiguityFindings.length > 0);
      assert.equal(q1.testCases[0].source, "ai_suggested");

      const firstKey = q1.ambiguityFindings[0].findingKey;

      // Ignore finding on v1
      const ignoreRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver1._id}/quality/findings/${encodeURIComponent(firstKey)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
          body: JSON.stringify({ status: "ignored", reason: "Accepted legacy phrasing" }),
        }
      );
      assert.equal(ignoreRes.status, 200);
      const updatedQ1 = (await ignoreRes.json()).quality;
      assert.equal(updatedQ1.ambiguityFindings.find((f) => f.findingKey === firstKey).status, "ignored");

      // Now scan v2: the ignored findingKey MUST stay ignored!
      const scan2Res = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver2._id}/quality/analyze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
          body: JSON.stringify({ projectType: "saas", useAi: false }),
        }
      );
      assert.equal(scan2Res.status, 201);
      const q2 = (await scan2Res.json()).quality;
      const persisted = q2.ambiguityFindings.find((f) => f.findingKey === firstKey);
      assert.equal(persisted.status, "ignored");
      assert.equal(persisted.decisionReason, "Accepted legacy phrasing");

      // IDOR isolation check
      const idorRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver1._id}/quality`,
        { headers: { Cookie: wsB.cookies } }
      );
      assert.equal(idorRes.status, 404);
    }
  );
});
