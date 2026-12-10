import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { finalizeAnalysisV2 } from "../src/schemas/analysisV2.js";
import { getIntegrationStatus, pushToIntegration } from "../src/services/integrations.js";
import { createMemoryModels, extractCookies, formatCookieHeader } from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

function makeV2() {
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/d2c-hinglish-new.json", import.meta.url), "utf8")
  );
  return finalizeAnalysisV2({
    stageA: fixture.stageA,
    stageB: fixture.stageB,
    stageC: fixture.stageC,
    mode: fixture.mode,
  });
}

test("manual brief edit creates a new version with editedBy and recomputes schedule totals", async () => {
  const models = createMemoryModels();
  const app = createApp({ models, rateLimits: { disabled: true } });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Editor", email: "ed@studio.test", password: "Password123", workspaceName: "Edit Studio" }),
    });
    const regData = await reg.json();
    const cookie = formatCookieHeader(extractCookies(reg).jar);

    const pRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Storefront" }),
    });
    const project = await pRes.json();

    const v1 = await models.ProjectVersion.create({
      projectId: project.id,
      workspaceId: project.workspaceId,
      versionNumber: 1,
      schemaVersion: 2,
      mode: "new_project",
      sourceText: "Storefront specs",
      result: makeV2(),
      createdBy: regData.user.id,
    });
    await models.Project.updateOne({ _id: project.id }, { $set: { currentVersionId: v1._id } });

    const editRes = await fetch(`${base}/api/projects/${project.id}/versions/${v1._id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        summary: "Updated storefront brief summary",
        phases: [
          { order: 1, name: "Discovery", durationDays: 2, dependsOn: [0], tasks: [{ title: "Workshop", effortPersonDays: 2 }] },
          { order: 2, name: "Frontend development", durationDays: 7, dependsOn: [1], tasks: [{ title: "UI", effortPersonDays: 7 }] },
        ],
        changeSummary: "Shortened frontend timeline to 7 days",
      }),
    });

    assert.equal(editRes.status, 201);
    const editBody = await editRes.json();
    assert.equal(editBody.version.versionNumber, 2);
    assert.equal(editBody.version.mode, "manual_edit");
    assert.equal(editBody.version.editedBy, regData.user.id);
    assert.equal(editBody.version.result.milestones.totalDurationDays, 9);
    assert.equal(editBody.version.result.milestones.frontendSummary, "Frontend work completed in 7 days");

    // Export endpoints for md, pdf, docx, csv all succeed
    for (const [ext, expectedMime] of [
      ["md", "text/markdown"],
      ["pdf", "application/pdf"],
      ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["csv", "text/csv"],
    ]) {
      const expRes = await fetch(
        `${base}/api/projects/${project.id}/versions/${editBody.version.id}/export.${ext}`,
        { headers: { Cookie: cookie } }
      );
      assert.equal(expRes.status, 200);
      assert.ok(expRes.headers.get("content-type").includes(expectedMime));
      assert.match(expRes.headers.get("content-disposition"), new RegExp(`\\.${ext}"$`));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("integrations status hides unconfigured providers and adapters push features when configured", async () => {
  assert.deepEqual(getIntegrationStatus({}), {
    jira: false,
    trello: false,
    notion: false,
    linear: false,
  });

  const features = [{ id: "F-001", title: "Checkout", description: "UPI flow", priority: "Must" }];
  const project = { name: "D2C App" };

  await assert.rejects(
    () => pushToIntegration("jira", { project, features, env: {} }),
    (err) => err.status === 400
  );

  // Mock Jira
  const jiraOut = await pushToIntegration("jira", {
    project,
    features,
    env: {
      JIRA_BASE_URL: "https://acme.atlassian.net",
      JIRA_EMAIL: "pm@acme.test",
      JIRA_API_TOKEN: "tok",
      JIRA_PROJECT_KEY: "D2C",
    },
    fetchFn: async () => new Response(JSON.stringify({ id: "1001", key: "D2C-1" }), { status: 201 }),
  });
  assert.equal(jiraOut.count, 1);
  assert.equal(jiraOut.items[0].id, "D2C-1");

  // Mock Trello, Notion, Linear
  const trelloOut = await pushToIntegration("trello", {
    project,
    features,
    env: { TRELLO_API_KEY: "k", TRELLO_TOKEN: "t", TRELLO_LIST_ID: "l" },
    fetchFn: async () => new Response(JSON.stringify({ id: "c1", shortUrl: "https://trello.com/c/1" }), { status: 200 }),
  });
  assert.equal(trelloOut.count, 1);

  const notionOut = await pushToIntegration("notion", {
    project,
    features,
    env: { NOTION_API_KEY: "n", NOTION_DATABASE_ID: "db1" },
    fetchFn: async () => new Response(JSON.stringify({ id: "p1", url: "https://notion.so/p1" }), { status: 200 }),
  });
  assert.equal(notionOut.count, 1);

  const linearOut = await pushToIntegration("linear", {
    project,
    features,
    env: { LINEAR_API_KEY: "lin", LINEAR_TEAM_ID: "t1" },
    fetchFn: async () =>
      new Response(
        JSON.stringify({ data: { issueCreate: { success: true, issue: { id: "i1", identifier: "ENG-1" } } } }),
        { status: 200 }
      ),
  });
  assert.equal(linearOut.items[0].id, "ENG-1");
});
