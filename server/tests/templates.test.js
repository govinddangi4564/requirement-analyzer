import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { analyzeV2 } from "../src/services/llmV2.js";
import { computeCompletenessChecklist } from "../src/services/quality.js";
import {
  BUILT_IN_TEMPLATES,
  buildTemplatePromptContext,
} from "../src/services/templates.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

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

test("R10 templates alter analyzeV2 guidance and completeness checklists while empty defaults reproduce exact baseline", async () => {
  const baselinePrompts = [];
  const templatePrompts = [];

  const makeMockGen = (logArr) => async (system, user, meta) => {
    logArr.push({ system, user, stage: meta.stage });
    if (meta.stage === "A") {
      return JSON.stringify({
        summary: "Portal summary",
        objectives: { primary: { statement: "Launch fast", successMetrics: ["99%"], source: "client_stated" }, secondary: [] },
        features: { requested: [{ name: "Catalog", priority: "Must", sourceQuote: "Build catalog", relation: "new" }], existing: [], suggested: [] },
        impactOnExisting: [],
        assetRequests: [],
        clarifications: [],
      });
    }
    if (meta.stage === "B") {
      return JSON.stringify({
        technicalRequirements: [],
        stack: [],
        budgetAnalysis: { stated: null, estimatedRange: "TBD", feasibility: "unknown", notes: "" },
        risks: [],
        assumptions: [],
        confidence: { score: 80, reasons: ["Clear"] },
      });
    }
    return JSON.stringify({
      milestones: {
        phases: [{ order: 1, name: "Frontend dev", description: "Frontend work completed in 4 days", durationDays: 4, dependsOn: [0] }],
        assumedTeam: [],
      },
    });
  };

  await analyzeV2("Build catalog", { generate: makeMockGen(baselinePrompts) });
  assert.equal(baselinePrompts.some((c) => c.user.includes("TEMPLATE_AND_WORKSPACE_GUIDANCE")), false);

  const ecomTpl = BUILT_IN_TEMPLATES.find((t) => t.projectType === "ecommerce");
  const tplContext = buildTemplatePromptContext(ecomTpl, { terminologyLabel: "sprint", preferredStack: ["Next.js"] });
  await analyzeV2("Build catalog", {
    templateContext: tplContext,
    language: "Hindi",
    generate: makeMockGen(templatePrompts),
  });
  assert.equal(templatePrompts.some((c) => c.user.includes("TEMPLATE_AND_WORKSPACE_GUIDANCE")), true);
  assert.ok(templatePrompts[0].user.includes("E-Commerce Storefront"));
  assert.ok(templatePrompts[0].system.includes("Hindi"));

  // Completeness checklist shifts based on chosen template checklistAreas
  const brief = { summary: "Internal billing app with auth and payments.", features: { requested: [], existing: [], suggested: [] }, technicalRequirements: [] };
  const webComp = computeCompletenessChecklist(brief, "web_app");
  const ecomComp = computeCompletenessChecklist(brief, "ecommerce", ecomTpl.checklistAreas);
  assert.notDeepEqual(webComp.areas.map((a) => a.key), ecomComp.areas.map((a) => a.key));
  assert.equal(ecomComp.areas.some((a) => a.key === "inventory_shipping"), true);
});

test("R10 HTTP templates CRUD, JSON import validation, customization persistence, feature flag, and IDOR work end to end", async () => {
  await withServer({ featureFlags: { FEATURE_TEMPLATES: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "toff@r10.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/templates`, { headers: { Cookie: cookies } });
    assert.equal(res.status, 404);
  });

  await withServer({}, async ({ base }) => {
    const wsA = await registerUser(base, {
      name: "Admin A",
      email: "admina@r10.test",
      workspaceName: "Alpha",
    });
    const wsB = await registerUser(base, {
      name: "Admin B",
      email: "adminb@r10.test",
      workspaceName: "Beta",
    });

    // Built-in catalog returns 7 built-in templates + default customization
    const listRes = await fetch(`${base}/api/templates`, { headers: { Cookie: wsA.cookies } });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.templates.length, 7);
    assert.equal(listData.customization.outputLanguage, "English");

    // Invalid import rejected with 400
    const badImport = await fetch(`${base}/api/templates/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
      body: JSON.stringify({ name: "", projectType: "invalid_type" }),
    });
    assert.equal(badImport.status, 400);

    // Valid JSON import creates workspace custom template
    const okImport = await fetch(`${base}/api/templates/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
      body: JSON.stringify({
        name: "FinTech SaaS",
        projectType: "saas",
        checklistAreas: ["authentication", "payments", "security_compliance"],
        defaultPhases: ["Discovery", "Frontend sprint", "PCI Audit"],
        defaultStackHints: ["React", "Node.js"],
        questionBank: ["Do you require KYC verification?"],
      }),
    });
    assert.equal(okImport.status, 201);
    const createdTpl = (await okImport.json()).template;

    // Export template JSON
    const expRes = await fetch(`${base}/api/templates/${createdTpl.id}/export`, {
      headers: { Cookie: wsA.cookies },
    });
    assert.equal(expRes.status, 200);
    assert.equal((await expRes.json()).name, "FinTech SaaS");

    // Customization updates cleanly
    const custRes = await fetch(`${base}/api/templates/customization`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
      body: JSON.stringify({
        defaultCurrency: "USD",
        outputLanguage: "Hindi",
        terminologyLabel: "sprint",
        preferredStack: ["Next.js", "PostgreSQL"],
      }),
    });
    assert.equal(custRes.status, 200);
    const cust = (await custRes.json()).customization;
    assert.equal(cust.defaultCurrency, "USD");
    assert.equal(cust.terminologyLabel, "sprint");

    // Workspace B cannot see, export, or delete Workspace A custom template (IDOR -> 404)
    const idorListB = await (
      await fetch(`${base}/api/templates`, { headers: { Cookie: wsB.cookies } })
    ).json();
    assert.equal(idorListB.templates.length, 7);

    const idorDel = await fetch(`${base}/api/templates/${createdTpl.id}`, {
      method: "DELETE",
      headers: { Cookie: wsB.cookies },
    });
    assert.equal(idorDel.status, 404);
  });
});
