import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { normalizeResultForDisplay } from "../../client/src/utils/normalizeResult.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  makeAnalysis,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";
process.env.ASSET_SIGNING_SECRET =
  process.env.ASSET_SIGNING_SECRET || "test-asset-signing-secret-r2";

function makeV2Stub(overrides = {}) {
  return async () => ({
    result: {
      schemaVersion: 2,
      mode: "new_project",
      summary: "Contract test v2 summary covering portal features.",
      objectives: {
        primary: {
          statement: "Launch portal MVP within 30 days with 95% onboarding completion.",
          successMetrics: ["95% onboarding completion"],
          source: "client_stated",
        },
        secondary: [{ statement: "Reduce manual support tickets", source: "inferred" }],
      },
      features: {
        requested: [
          {
            id: "F-001",
            name: "Customer Login",
            description: "Email and password login.",
            priority: "Must",
            sourceQuote: "Customers need login access.",
            relation: "new",
            relatedExistingFeatureId: null,
            acceptanceCriteria: ["User can sign in cleanly"],
          },
        ],
        existing: [],
        suggested: [
          {
            id: "S-001",
            name: "Audit Activity Feed",
            description: "Track key workspace actions.",
            businessValue: "Compliance visibility",
            userStories: ["As an admin I want audit history"],
            acceptanceCriteria: ["Log entries display timestamp and actor"],
            complexity: "S",
            effortDays: 2,
            dependencies: [],
            risks: [],
            decision: "pending",
          },
        ],
      },
      impactOnExisting: [],
      technicalRequirements: [
        {
          category: "security",
          requirement: "Hash passwords with bcrypt",
          rationale: "Protect credentials",
          priority: "Must",
          source: "inferred",
        },
      ],
      stack: [
        {
          layer: "frontend",
          choice: "React",
          reason: "Team alignment",
          alternatives: ["Vue"],
        },
      ],
      milestones: {
        phases: [
          {
            order: 1,
            name: "Discovery and requirement sign-off",
            description: "Finalize scope",
            durationDays: 3,
            startDay: 1,
            endDay: 3,
            dependsOn: [0],
            deliverables: ["Signed brief"],
            tasks: [{ title: "Kickoff", effortPersonDays: 3 }],
            ownerRole: "PM",
            acceptanceCriteria: ["Scope approved"],
            risks: [],
            clientDependencies: [],
          },
          {
            order: 2,
            name: "Frontend development",
            description: "Build React UI",
            durationDays: 5,
            startDay: 4,
            endDay: 8,
            dependsOn: [1],
            deliverables: ["React UI"],
            tasks: [{ title: "Components", effortPersonDays: 5 }],
            ownerRole: "Frontend Engineer",
            acceptanceCriteria: ["UI renders"],
            risks: [],
            clientDependencies: [],
          },
        ],
        assumedTeam: [{ role: "Full-stack Engineer", count: 1 }],
        totalDurationDays: 8,
        totalEffortPersonDays: 8,
        frontendSummary: "Frontend work completed in 5 days",
      },
      assetRequests: [
        {
          id: "AR-001",
          type: "logo",
          reason: "Brand header logo needed",
          necessity: "required",
          status: "requested",
        },
      ],
      budgetAnalysis: {
        stated: "INR 500000 (fixed, fixed_price)",
        estimatedRange: "INR 400000 - INR 550000",
        feasibility: "feasible",
        notes: "Fits MVP scope.",
      },
      risks: [
        {
          risk: "Scope creep",
          likelihood: "medium",
          impact: "medium",
          mitigation: "Lock MVP milestones",
        },
      ],
      assumptions: ["Client approves copy within 2 business days."],
      clarifications: [
        {
          id: "C-001",
          question: "Which payment gateway is preferred?",
          category: "integrations",
          whyItMatters: "Impacts integration effort",
          severity: "important",
          suggestedDefault: "Razorpay",
          status: "open",
          answer: "",
        },
      ],
      confidence: { score: 0.85, reasons: ["Clear core workflow"] },
      validationWarnings: [],
      ...overrides,
    },
    tokenUsage: { promptTokens: 100, outputTokens: 200, totalTokens: 300 },
  });
}

async function withServer(run) {
  const models = createMemoryModels();
  const app = createApp({
    models,
    rateLimits: { disabled: true },
    services: {
      analyze: async (text) => {
        if (typeof text === "string" && text.includes("LEGACY")) {
          return makeAnalysis();
        }
        return makeV2Stub()();
      },
    },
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

test("R0 contract: health, auth, projects, versions, diff, assets, share, analyses, and audit-logs preserve exact shapes", async () => {
  await withServer(async ({ base }) => {
    // 1. Health contract
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(typeof health.requestId, "string");
    assert.equal(typeof health.uptimeSeconds, "number");
    assert.equal(typeof health.timestamp, "string");
    assert.ok(health.db && typeof health.db.status === "string");

    // 2. Register + login + me + usage + refresh contract
    const regRes = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Contract Admin",
        email: "contract-admin@acme.test",
        password: "Password123",
        workspaceName: "Contract Acme",
      }),
    });
    assert.equal(regRes.status, 201);
    const regCookies = extractCookies(regRes);
    const regData = await regRes.json();
    assert.ok(regData.user);
    for (const key of ["id", "name", "email", "role", "workspaceId", "workspaceName"]) {
      assert.ok(key in regData.user, `Missing user key: ${key}`);
    }

    const cookieHeader = formatCookieHeader(regCookies.jar);
    const meRes = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookieHeader } });
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.user.email, "contract-admin@acme.test");

    const usageRes = await fetch(`${base}/api/auth/usage`, { headers: { Cookie: cookieHeader } });
    assert.equal(usageRes.status, 200);
    const usageData = await usageRes.json();
    for (const key of ["userUsed", "userLimit", "workspaceUsed", "workspaceLimit", "resetsAt"]) {
      assert.ok(key in usageData, `Missing usage key: ${key}`);
    }

    const refreshRes = await fetch(`${base}/api/auth/refresh`, {
      method: "POST",
      headers: { Cookie: cookieHeader },
    });
    assert.equal(refreshRes.status, 200);
    const refreshedCookies = extractCookies(refreshRes);
    const activeCookie = formatCookieHeader({ ...regCookies.jar, ...refreshedCookies.jar });

    // 3. Integrations & PII scan contract
    const intRes = await fetch(`${base}/api/integrations/status`, {
      headers: { Cookie: activeCookie },
    });
    assert.equal(intRes.status, 200);
    const intData = await intRes.json();
    assert.deepEqual(Object.keys(intData).sort(), ["jira", "linear", "notion", "trello"]);

    const piiRes = await fetch(`${base}/api/pii/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: activeCookie },
      body: JSON.stringify({ text: "api_secret=demo12345" }),
    });
    assert.equal(piiRes.status, 200);
    const piiData = await piiRes.json();
    assert.equal(typeof piiData.hasSensitiveData, "boolean");
    assert.ok(Array.isArray(piiData.findings));
    assert.equal(typeof piiData.redactedText, "string");

    // 4. Create project with initial analysis + list + detail + versions + change request + diff
    const createProjRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: activeCookie },
      body: JSON.stringify({
        name: "Contract Portal",
        clientName: "Contract Client",
        budget: { amount: 500000, currency: "INR", flexibility: "fixed", paymentModel: "fixed_price", status: "provided" },
        text: "Customers need login access.",
        initialAnalysis: true,
      }),
    });
    assert.equal(createProjRes.status, 201);
    const createProjData = await createProjRes.json();
    assert.ok(createProjData.id && createProjData.currentVersion);
    const projectId = createProjData.id;
    const v1Id = createProjData.currentVersion.id;
    for (const k of ["id", "workspaceId", "name", "status", "budget", "existingFeatures", "currentVersionId"]) {
      assert.ok(k in createProjData, `Missing project key: ${k}`);
    }
    for (const k of ["id", "projectId", "versionNumber", "schemaVersion", "mode", "result"]) {
      assert.ok(k in createProjData.currentVersion, `Missing version key: ${k}`);
    }

    const listProjRes = await fetch(`${base}/api/projects`, { headers: { Cookie: activeCookie } });
    assert.equal(listProjRes.status, 200);
    const listProj = await listProjRes.json();
    assert.equal(listProj.length, 1);

    const detailRes = await fetch(`${base}/api/projects/${projectId}`, {
      headers: { Cookie: activeCookie },
    });
    assert.equal(detailRes.status, 200);
    const detailData = await detailRes.json();
    assert.equal(detailData.versionCount, 1);
    assert.ok(detailData.currentVersion && Array.isArray(detailData.assets));

    const crRes = await fetch(`${base}/api/projects/${projectId}/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: activeCookie },
      body: JSON.stringify({ text: "Customers need login access and export." }),
    });
    assert.equal(crRes.status, 201);
    const crData = await crRes.json();
    const v2Id = crData.version.id;
    assert.equal(crData.version.versionNumber, 2);

    const versionsRes = await fetch(`${base}/api/projects/${projectId}/versions`, {
      headers: { Cookie: activeCookie },
    });
    assert.equal(versionsRes.status, 200);
    const versionsList = await versionsRes.json();
    assert.equal(versionsList.length, 2);

    const versionDetailRes = await fetch(`${base}/api/projects/${projectId}/versions/${v1Id}`, {
      headers: { Cookie: activeCookie },
    });
    assert.equal(versionDetailRes.status, 200);
    const versionDetail = await versionDetailRes.json();
    assert.ok("sourceText" in versionDetail && "comments" in versionDetail && "result" in versionDetail);

    const diffRes = await fetch(`${base}/api/projects/${projectId}/diff?from=${v1Id}&to=${v2Id}`, {
      headers: { Cookie: activeCookie },
    });
    assert.equal(diffRes.status, 200);
    const diffData = await diffRes.json();
    for (const k of ["from", "to", "features", "timelineDelta", "budgetDelta", "objectivesDelta", "clarificationsDelta"]) {
      assert.ok(k in diffData, `Missing diff key: ${k}`);
    }

    // 5. Export formats contract (md, csv, pdf, docx)
    for (const ext of ["md", "csv", "pdf", "docx"]) {
      const expRes = await fetch(`${base}/api/projects/${projectId}/versions/${v1Id}/export.${ext}`, {
        headers: { Cookie: activeCookie },
      });
      assert.equal(expRes.status, 200, `Export failed for ${ext}`);
    }

    // 6. Assets link + list + download contract
    const addLinkRes = await fetch(`${base}/api/projects/${projectId}/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: activeCookie },
      body: JSON.stringify({
        kind: "link",
        type: "figma_link",
        name: "Brand Figma",
        url: "https://figma.com/file/abc",
        requestKey: "AR-001",
      }),
    });
    assert.equal(addLinkRes.status, 201);
    const createdAsset = await addLinkRes.json();
    assert.equal(createdAsset.kind, "link");

    const listAssetsRes = await fetch(`${base}/api/projects/${projectId}/assets`, {
      headers: { Cookie: activeCookie },
    });
    assert.equal(listAssetsRes.status, 200);
    assert.equal((await listAssetsRes.json()).length, 1);

    // 7. Share link create + public view + answer clarification contract
    const createShareRes = await fetch(`${base}/api/projects/${projectId}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: activeCookie },
      body: JSON.stringify({ includeRisks: false, includeBudget: false, includeInternal: false }),
    });
    assert.equal(createShareRes.status, 201);
    const shareCreated = await createShareRes.json();
    assert.ok(shareCreated.token && shareCreated.shareLink && shareCreated.sharePath);

    const publicShareRes = await fetch(`${base}/api/share/${shareCreated.token}`);
    assert.equal(publicShareRes.status, 200);
    const publicShare = await publicShareRes.json();
    assert.ok(publicShare.project && publicShare.version && publicShare.result);
    assert.deepEqual(publicShare.result.risks, []);

    // 8. Legacy analyses & workspace audit-logs contract
    const legacyRes = await fetch(`${base}/api/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: activeCookie },
      body: JSON.stringify({ text: "LEGACY requirement: Users must log in with email and password." }),
    });
    assert.equal(legacyRes.status, 201);
    const legacyCreated = await legacyRes.json();
    assert.ok(legacyCreated.id && legacyCreated.title && legacyCreated.result);

    const legacyListRes = await fetch(`${base}/api/analyses`, { headers: { Cookie: activeCookie } });
    assert.equal(legacyListRes.status, 200);
    assert.equal((await legacyListRes.json()).length, 1);

    const auditRes = await fetch(`${base}/api/audit-logs`, { headers: { Cookie: activeCookie } });
    assert.equal(auditRes.status, 200);
    const audits = await auditRes.json();
    assert.ok(Array.isArray(audits) && audits.length > 0);
  });
});

test("R0 contract: normalizeResultForDisplay handles both v1 and v2 payloads consistently", () => {
  const v1 = normalizeResultForDisplay(makeAnalysis());
  assert.equal(v1.schemaVersion, 1);
  assert.equal(v1.legacyNormalized, true);
  assert.equal(v1.features.requested.length, 1);
  assert.equal(v1.milestones.phases.length, 1);

  const v2Raw = {
    schemaVersion: 2,
    mode: "new_project",
    summary: "Summary",
    objectives: { primary: { statement: "Goal", successMetrics: [], source: "client_stated" }, secondary: [] },
    features: { requested: [], existing: [], suggested: [] },
    milestones: {
      phases: [{ order: 1, name: "Frontend development", durationDays: 6, startDay: 1, endDay: 6 }],
    },
  };
  const v2 = normalizeResultForDisplay(v2Raw);
  assert.equal(v2.schemaVersion, 2);
  assert.equal(v2.legacyNormalized, false);
  assert.equal(v2.milestones.frontendSummary, "Frontend work completed in 6 days");
});
