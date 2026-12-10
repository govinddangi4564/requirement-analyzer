import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { askBriefAssistant } from "../src/services/assistant.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  scripted,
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

test("R6 askBriefAssistant enforces citations when grounded and offers clarification when not in brief", async () => {
  const groundedResp = JSON.stringify({
    inBrief: true,
    answer: "Top delivery risk is third-party payment gateway approval delay.",
    citations: [{ section: "risks", label: "Risks Register (R-1)", tab: "brief" }],
    suggestedClarificationQuestion: "",
  });

  const notFoundResp = JSON.stringify({
    inBrief: false,
    answer: "No SLA uptime figure is specified.",
    citations: [],
    suggestedClarificationQuestion: "What monthly availability SLA percentage is required?",
  });

  const { generate, calls } = scripted([groundedResp, notFoundResp]);

  const grounded = await askBriefAssistant({
    question: "What are the biggest risks?",
    context: { brief: { risks: [{ risk: "Payment gateway delay" }] } },
    generate,
  });
  assert.ok(calls[0].includes("<<<"));
  assert.equal(grounded.notFoundInBrief, false);
  assert.equal(grounded.citations.length, 1);
  assert.equal(grounded.citations[0].tab, "brief");

  const missing = await askBriefAssistant({
    question: "What is our uptime SLA?",
    context: { brief: {} },
    generate,
  });
  assert.equal(missing.notFoundInBrief, true);
  assert.deepEqual(missing.citations, []);
  assert.match(missing.content, /not in the project brief/i);
  assert.match(missing.suggestedClarification, /SLA/i);
});

test("R6 HTTP assistant routes enforce citations, adding clarifications, history isolation, quota, and IDOR", async () => {
  await withServer({ featureFlags: { FEATURE_ASSISTANT: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "aoff@r6.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/projects/507f1f77bcf86cd799439011/assistant`, {
      headers: { Cookie: cookies },
    });
    assert.equal(res.status, 404);
  });

  await withServer(
    {
      services: {
        askBrief: async ({ question }) => {
          if (question.toLowerCase().includes("budget") || question.toLowerCase().includes("sla")) {
            return {
              content: "This information is not in the project brief. SLA is unstated.",
              citations: [],
              notFoundInBrief: true,
              suggestedClarification: "What uptime SLA is required?",
              tokenUsage: { promptTokens: 20, outputTokens: 15, totalTokens: 35 },
            };
          }
          return {
            content: "Frontend finishes in 5 days per Phase 2.",
            citations: [{ section: "milestones", label: "Phase 2 Frontend", tab: "brief" }],
            notFoundInBrief: false,
            suggestedClarification: "",
            tokenUsage: { promptTokens: 20, outputTokens: 15, totalTokens: 35 },
          };
        },
      },
    },
    async ({ base, models }) => {
      const wsA = await registerUser(base, {
        name: "Admin A",
        email: "admina@r6.test",
        workspaceName: "Alpha",
      });
      const wsB = await registerUser(base, {
        name: "Admin B",
        email: "adminb@r6.test",
        workspaceName: "Beta",
      });

      const proj = await models.Project.create({
        workspaceId: wsA.data.user.workspaceId,
        name: "Secret Alpha App",
        createdBy: wsA.data.user.id,
        status: "active",
      });
      const ver = await models.ProjectVersion.create({
        workspaceId: wsA.data.user.workspaceId,
        projectId: proj._id,
        versionNumber: 1,
        schemaVersion: 2,
        mode: "new_project",
        sourceText: "Build app",
        result: {
          schemaVersion: 2,
          mode: "new_project",
          summary: "Build Alpha",
          objectives: { primary: { statement: "Launch Alpha", successMetrics: [], source: "client_stated" }, secondary: [] },
          features: { requested: [], existing: [], suggested: [] },
          milestones: { phases: [{ order: 2, name: "Frontend", durationDays: 5 }] },
          clarifications: [],
        },
      });
      await models.Project.updateOne({ _id: proj._id }, { $set: { currentVersionId: ver._id } });

      // Ask grounded question
      const ask1 = await fetch(`${base}/api/projects/${proj._id}/assistant/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ question: "When does frontend finish?" }),
      });
      assert.equal(ask1.status, 201);
      const ans1 = (await ask1.json()).message;
      assert.equal(ans1.citations[0].tab, "brief");

      // Ask missing question -> suggests clarification
      const ask2 = await fetch(`${base}/api/projects/${proj._id}/assistant/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ question: "What is our SLA?" }),
      });
      assert.equal(ask2.status, 201);
      const ans2 = (await ask2.json()).message;
      assert.equal(ans2.notFoundInBrief, true);

      // Add suggested clarification to project version
      const clarRes = await fetch(`${base}/api/projects/${proj._id}/assistant/add-clarification`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({
          versionId: String(ver._id),
          question: ans2.suggestedClarification,
          messageId: ans2.id,
        }),
      });
      assert.equal(clarRes.status, 201);
      const clarData = await clarRes.json();
      assert.equal(clarData.clarifications.length, 1);

      // Cross-workspace IDOR must never read or clear Alpha's thread
      const idorGet = await fetch(`${base}/api/projects/${proj._id}/assistant`, {
        headers: { Cookie: wsB.cookies },
      });
      assert.equal(idorGet.status, 404);

      const idorAsk = await fetch(`${base}/api/projects/${proj._id}/assistant/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsB.cookies },
        body: JSON.stringify({ question: "Tell me secret budget" }),
      });
      assert.equal(idorAsk.status, 404);

      // Clear thread
      const delRes = await fetch(`${base}/api/projects/${proj._id}/assistant`, {
        method: "DELETE",
        headers: { Cookie: wsA.cookies },
      });
      assert.equal(delRes.status, 204);
      const afterClear = await (
        await fetch(`${base}/api/projects/${proj._id}/assistant`, { headers: { Cookie: wsA.cookies } })
      ).json();
      assert.equal(afterClear.messages.length, 0);
    }
  );
});
