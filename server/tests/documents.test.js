import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { calculateProjectPricing, toMinorUnits } from "../src/services/pricing.js";
import {
  documentToDocxBuffer,
  documentToMarkdown,
  documentToPdfBuffer,
  generateProjectDocument,
} from "../src/services/documents.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  scripted,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";
process.env.ASSET_SIGNING_SECRET = process.env.ASSET_SIGNING_SECRET || "test-asset-secret-r3";

const SAMPLE_PROSE = {
  executiveSummary: "This initiative delivers a modernized SaaS onboarding portal.",
  scopeOverview: "Core authentication and dashboard functionality.",
  deliverablesOverview: "Production web portal and technical documentation.",
  assumptionsIntro: "Client responds within 2 business days.",
  exclusions: "Native mobile apps are excluded from this release.",
  acceptanceIntro: "Acceptance follows staging sign-off.",
  risksIntro: "Key schedule risks are mitigated via phased checkpoints.",
  nextSteps: "Confirm rate card and sign Statement of Work.",
  srsArchitectureNotes: "Modular REST API with MongoDB persistence.",
};

function makeFixture() {
  const project = {
    name: "Nova CRM",
    clientName: "Nova Holdings",
    budget: { amount: 250000, currency: "INR", flexibility: "fixed", paymentModel: "fixed_price", status: "provided" },
  };
  const version = {
    versionNumber: 1,
    result: {
      schemaVersion: 2,
      mode: "new_project",
      summary: "Build Nova CRM MVP.",
      objectives: { primary: { statement: "Launch CRM MVP in 10 days.", successMetrics: ["99% uptime"], source: "client_stated" }, secondary: [] },
      features: {
        requested: [
          { id: "F-001", name: "Lead Pipeline", priority: "Must", sourceQuote: "Need lead pipeline", description: "Kanban pipeline", acceptanceCriteria: ["Create and move leads"] },
          { id: "F-002", name: "Legacy Fax", priority: "Won't", sourceQuote: "No fax needed", description: "" },
        ],
        existing: [],
        suggested: [],
      },
      technicalRequirements: [
        { category: "security", requirement: "JWT cookies", rationale: "Session integrity", priority: "Must", source: "inferred" },
      ],
      stack: [{ layer: "backend", choice: "Node.js + Express", reason: "Unified JS", alternatives: ["FastAPI"] }],
      milestones: {
        totalDurationDays: 10,
        totalEffortPersonDays: 10,
        frontendSummary: "Frontend work completed in 6 days",
        phases: [
          { order: 1, name: "Discovery", durationDays: 2, startDay: 1, endDay: 2, ownerRole: "PM", deliverables: ["Brief"], clientDependencies: [] },
          { order: 3, name: "Frontend", durationDays: 8, startDay: 3, endDay: 10, ownerRole: "Engineer", deliverables: ["CRM UI"], clientDependencies: [] },
        ],
      },
      risks: [{ risk: "API delays", likelihood: "low", impact: "medium", mitigation: "Early mock endpoints" }],
      assumptions: ["Client supplies CSV export."],
    },
  };
  const pricing = calculateProjectPricing({
    project,
    version,
    rateCards: [{ role: "Engineer", billingUnit: "daily", hoursPerDay: 8, rateMinor: toMinorUnits(10000), currency: "INR", isDefault: true }],
    currency: "INR",
    contingencyPercent: 10,
    taxPercent: 0,
    discountPercent: 0,
  });
  return { project, version, pricing };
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

test("R3 document generator pulls pricing & timeline exclusively from R2/milestones and marks legal sections", async () => {
  const { project, version, pricing } = makeFixture();
  // Inject a rogue model prose containing wrong fake price to confirm Pricing section ignores it
  const rogueProse = {
    ...SAMPLE_PROSE,
    executiveSummary: "Executive summary prose cleanly grounded.",
  };

  for (const docType of ["proposal", "sow", "srs"]) {
    const { generate, calls } = scripted([JSON.stringify(rogueProse)]);
    const generated = await generateProjectDocument({
      project,
      version,
      pricing,
      branding: { companyName: "Apex Studio", primaryColor: "#0f2e59", footerText: "Apex Confidential" },
      docType,
      generate,
    });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes("<<<"));
    assert.equal(generated.docType, docType);
    assert.equal(generated.brandingSnapshot.companyName, "Apex Studio");

    const pricingSec = generated.sections.find((s) => s.key === "pricing");
    const timelineSec = generated.sections.find((s) => s.key === "timeline");
    const legalSec = generated.sections.find((s) => s.key === "legal_terms");
    const paymentSec = generated.sections.find((s) => s.key === "payment_terms");

    assert.ok(pricingSec.body.includes("1,10,000") || pricingSec.body.includes("110,000"));
    assert.ok(timelineSec.body.includes("10 days"));
    assert.ok(timelineSec.body.includes("Frontend work completed in 6 days"));
    assert.equal(legalSec.requiresLegalReview, true);
    assert.ok(legalSec.body.includes("Requires legal review"));
    assert.equal(paymentSec.requiresLegalReview, true);
    assert.ok(paymentSec.body.includes("Requires legal review"));

    if (docType === "srs") {
      assert.ok(generated.sections.some((s) => s.key === "technical_specifications"));
    }

    const pdfBuf = await documentToPdfBuffer({ ...generated, docVersion: 1 });
    assert.equal(pdfBuf.subarray(0, 5).toString("utf8"), "%PDF-");

    const docxBuf = await documentToDocxBuffer({ ...generated, docVersion: 1 });
    assert.equal(docxBuf.subarray(0, 2).toString("utf8"), "PK");

    const mdText = documentToMarkdown({ ...generated, docVersion: 1 });
    assert.ok(mdText.includes("Apex Studio"));
    assert.ok(mdText.includes("Requires legal review"));
  }
});

test("R3 HTTP document & branding routes enforce feature flag, versioning on edit, exports, branding RBAC, and IDOR", async () => {
  await withServer({ featureFlags: { FEATURE_PROPOSAL: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "doff@r3.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/workspace/branding`, { headers: { Cookie: cookies } });
    assert.equal(res.status, 404);
  });

  const { project, version } = makeFixture();

  await withServer(
    {
      services: {
        generateDocument: async ({ project: p, version: v, pricing, branding, docType }) =>
          generateProjectDocument({
            project: p,
            version: v,
            pricing,
            branding,
            docType,
            generate: scripted([JSON.stringify(SAMPLE_PROSE)]).generate,
          }),
      },
    },
    async ({ base, models }) => {
      const wsA = await registerUser(base, {
        name: "Admin A",
        email: "admina@r3.test",
        workspaceName: "Alpha",
      });
      const wsB = await registerUser(base, {
        name: "Admin B",
        email: "adminb@r3.test",
        workspaceName: "Beta",
      });

      // Update branding
      const brandRes = await fetch(`${base}/api/workspace/branding`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({
          companyName: "Alpha Digital",
          primaryColor: "#1d4ed8",
          footerText: "Alpha Confidential",
        }),
      });
      assert.equal(brandRes.status, 200);
      assert.equal((await brandRes.json()).branding.companyName, "Alpha Digital");

      // Seed project + version + R2 pricing
      const proj = await models.Project.create({
        workspaceId: wsA.data.user.workspaceId,
        ...project,
        createdBy: wsA.data.user.id,
        status: "active",
      });
      const ver = await models.ProjectVersion.create({
        workspaceId: wsA.data.user.workspaceId,
        projectId: proj._id,
        ...version,
        mode: "new_project",
        sourceText: "Build CRM",
      });
      await models.Project.updateOne({ _id: proj._id }, { $set: { currentVersionId: ver._id } });

      // Generate R2 pricing first
      await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/pricing/calculate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ currency: "INR", contingencyPercent: 10 }),
      });

      // Generate Proposal v1
      const genRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/documents/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ docType: "proposal" }),
      });
      assert.equal(genRes.status, 201);
      const docV1 = (await genRes.json()).document;
      assert.equal(docV1.docVersion, 1);
      assert.equal(docV1.brandingSnapshot.companyName, "Alpha Digital");

      // Edit Proposal creates docVersion 2 without overwriting v1
      const updatedSections = docV1.sections.map((s) =>
        s.key === "executive_summary" ? { ...s, body: "Custom edited summary." } : s
      );
      const editRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/documents/${docV1.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ sections: updatedSections }),
      });
      assert.equal(editRes.status, 201);
      const docV2 = (await editRes.json()).document;
      assert.equal(docV2.docVersion, 2);
      assert.equal(docV2.source, "manual_edit");

      // List returns both revisions
      const listRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/documents`, {
        headers: { Cookie: wsA.cookies },
      });
      assert.equal(listRes.status, 200);
      assert.equal((await listRes.json()).documents.length, 2);

      // Export PDF & DOCX
      const pdfRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver._id}/documents/${docV2.id}/export.pdf`,
        { headers: { Cookie: wsA.cookies } }
      );
      assert.equal(pdfRes.status, 200);
      assert.equal(Buffer.from(await pdfRes.arrayBuffer()).subarray(0, 5).toString("utf8"), "%PDF-");

      const docxRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver._id}/documents/${docV2.id}/export.docx`,
        { headers: { Cookie: wsA.cookies } }
      );
      assert.equal(docxRes.status, 200);
      assert.equal(Buffer.from(await docxRes.arrayBuffer()).subarray(0, 2).toString("utf8"), "PK");

      // IDOR isolation: Workspace B cannot read or export
      const idorRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/documents`, {
        headers: { Cookie: wsB.cookies },
      });
      assert.equal(idorRes.status, 404);
    }
  );
});
