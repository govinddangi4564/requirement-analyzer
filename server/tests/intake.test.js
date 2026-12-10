import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { combineSourceInputs } from "../src/services/ingest.js";
import { ensureBudgetClarification } from "../src/services/intake.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  makeAnalysis,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

async function withServer(analyzeStub, run) {
  const models = createMemoryModels();
  const app = createApp({
    models,
    services: { analyze: analyzeStub },
    rateLimits: { disabled: true },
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

async function registerUser(base, email, workspace = "Intake Studio") {
  const res = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Tester", email, password: "Password123", workspaceName: workspace }),
  });
  return formatCookieHeader(extractCookies(res).jar);
}

test("combineSourceInputs combines pasted text and multiple documents and enforces max chars", async () => {
  const { sourceText, sourceFiles } = await combineSourceInputs({
    text: "Main notes",
    files: [
      { originalname: "a.txt", mimetype: "text/plain", buffer: Buffer.from("Doc A", "utf8") },
      { originalname: "b.txt", mimetype: "text/plain", buffer: Buffer.from("Doc B", "utf8") },
    ],
  });

  assert.match(sourceText, /Main notes/);
  assert.match(sourceText, /--- Document: a\.txt ---\nDoc A/);
  assert.match(sourceText, /--- Document: b\.txt ---\nDoc B/);
  assert.equal(sourceFiles.length, 2);

  await assert.rejects(
    () => combineSourceInputs({ text: "x".repeat(60001), files: [] }),
    (err) => err.status === 413
  );
});

test("ensureBudgetClarification adds blocking clarification when budget is not_provided", () => {
  const v2 = ensureBudgetClarification(
    { schemaVersion: 2, clarifications: [] },
    { status: "not_provided" }
  );
  assert.equal(v2.clarifications.length, 1);
  assert.equal(v2.clarifications[0].severity, "blocking");
  assert.equal(v2.clarifications[0].category, "budget");

  const v1 = ensureBudgetClarification(makeAnalysis(), { status: "not_provided" });
  assert.match(v1.clarificationQuestions[0], /BLOCKING.*budget/i);
});

test("new-project intake validates budget and creates blocking clarification when budget is skipped", async () => {
  const seenContexts = [];
  await withServer(
    async (sourceText, options) => {
      seenContexts.push({ sourceText, options });
      return {
        ...makeAnalysis(),
        schemaVersion: 2,
        clarifications: [],
      };
    },
    async ({ base, models }) => {
      const cookie = await registerUser(base, "intake@acme.test");

      // Missing budget on initialAnalysis returns 400
      const noBudget = await fetch(`${base}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "No Budget Project",
          initialAnalysis: { text: "Users must log in." },
        }),
      });
      assert.equal(noBudget.status, 400);

      // Budget explicitly not_provided succeeds and attaches blocking clarification
      const skippedRes = await fetch(`${base}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "Skipped Budget App",
          clientName: "Beta Corp",
          budget: { status: "not_provided", currency: "INR" },
          initialAnalysis: { text: "Users must log in with email and password." },
        }),
      });
      assert.equal(skippedRes.status, 201);
      const created = await skippedRes.json();
      assert.equal(created.budget.status, "not_provided");
      assert.equal(created.currentVersion.versionNumber, 1);
      assert.equal(created.currentVersion.mode, "new_project");
      assert.equal(created.currentVersion.result.clarifications[0].severity, "blocking");
      assert.equal(created.currentVersion.result.clarifications[0].category, "budget");
      assert.equal(models.ProjectVersion.docs.length, 1);
      assert.equal(seenContexts[0].options.mode, "new_project");
    }
  );
});

test("new-project multipart multi-doc intake and existing-project change-request flow preserve version history", async () => {
  const calls = [];
  await withServer(
    async (sourceText, options) => {
      calls.push({ sourceText, options });
      return makeAnalysis();
    },
    async ({ base, models }) => {
      const cookie = await registerUser(base, "flow@acme.test");

      // Step 1: New project with provided budget + 2 uploaded files + pasted text
      const createForm = new FormData();
      createForm.append(
        "payload",
        JSON.stringify({
          name: "Clinic Booking",
          clientName: "Apex Clinic",
          budget: {
            status: "provided",
            amount: 400000,
            currency: "INR",
            flexibility: "flexible",
            paymentModel: "fixed_price",
          },
          initialAnalysis: { text: "Initial notes: Users must log in with email and password." },
        })
      );
      createForm.append("files", new Blob(["Extra scope PDF text"], { type: "text/plain" }), "scope.txt");
      createForm.append("files", new Blob(["Branding notes"], { type: "text/plain" }), "brand.txt");

      const createRes = await fetch(`${base}/api/projects`, {
        method: "POST",
        headers: { Cookie: cookie },
        body: createForm,
      });
      assert.equal(createRes.status, 201);
      const project = await createRes.json();
      assert.equal(project.currentVersion.sourceFiles.length, 2);
      assert.match(project.currentVersion.sourceText, /scope\.txt/);
      assert.match(project.currentVersion.sourceText, /brand\.txt/);

      // Step 2: Existing project change request adds version 2 without overwriting version 1
      const crForm = new FormData();
      crForm.append("text", "Add video consultation module and Razorpay payments.");
      crForm.append("changeSummary", "Telehealth video + payments CR");
      crForm.append("files", new Blob(["Payment spec"], { type: "text/plain" }), "payments.txt");

      const crRes = await fetch(`${base}/api/projects/${project.id}/analyses`, {
        method: "POST",
        headers: { Cookie: cookie },
        body: crForm,
      });
      assert.equal(crRes.status, 201);
      const crBody = await crRes.json();

      assert.equal(crBody.version.versionNumber, 2);
      assert.equal(crBody.version.mode, "change_request");
      assert.equal(crBody.version.parentVersionId, project.currentVersion.id);
      assert.equal(models.ProjectVersion.docs.length, 2);
      assert.equal(calls[1].options.mode, "change_request");
      assert.ok(calls[1].options.previousVersion);
      assert.equal(crBody.project.currentVersionId, crBody.version.id);
    }
  );
});
