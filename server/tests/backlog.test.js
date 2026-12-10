import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { computeBacklogTotals } from "../src/schemas/backlog.js";
import {
  backlogToCsv,
  backlogToMarkdown,
  generateBacklogFromVersion,
} from "../src/services/backlog.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  scripted,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

function makeSampleVersion() {
  return {
    _id: "507f1f77bcf86cd799439011",
    versionNumber: 1,
    result: {
      schemaVersion: 2,
      mode: "new_project",
      summary: "Build an e-commerce store portal.",
      objectives: {
        primary: { statement: "Launch MVP portal in 30 days.", successMetrics: ["100% uptime"], source: "client_stated" },
        secondary: [],
      },
      features: {
        requested: [
          {
            id: "F-001",
            name: "Product Catalog",
            description: "Searchable catalog with categories",
            priority: "Must",
            sourceQuote: "Customers need to search the product catalog.",
            relation: "new",
            relatedExistingFeatureId: null,
            acceptanceCriteria: ["Search matches title and SKU"],
          },
          {
            id: "F-002",
            name: "Cart & Checkout",
            description: "Shopping cart and checkout flow",
            priority: "Should",
            sourceQuote: "Add cart and checkout.",
            relation: "new",
            relatedExistingFeatureId: null,
            acceptanceCriteria: ["Cart computes total accurately"],
          },
        ],
        existing: [],
        suggested: [
          {
            id: "S-001",
            name: "Saved Wishlist",
            description: "Allow saving favorites",
            businessValue: "Repeat visits",
            userStories: [],
            acceptanceCriteria: [],
            complexity: "S",
            effortDays: 2,
            dependencies: [],
            risks: [],
            decision: "accepted",
          },
        ],
      },
      milestones: {
        phases: [
          { order: 1, name: "Discovery", durationDays: 3 },
          { order: 3, name: "Frontend development", durationDays: 8 },
          { order: 4, name: "Backend/API development", durationDays: 6 },
        ],
      },
    },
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

test("R1 backlog service generates epics & parallel stories with repair retry and code-computed totals", async () => {
  const planResponse = JSON.stringify({
    epics: [
      {
        id: "EP-001",
        title: "Storefront Catalog",
        description: "Customer browsing & search",
        priority: "Must",
        linkedFeatureIds: ["F-001", "S-001"],
        linkedPhaseOrder: 3,
      },
      {
        id: "EP-002",
        title: "Checkout & Orders",
        description: "Cart & order processing",
        priority: "Should",
        linkedFeatureIds: ["F-002"],
        linkedPhaseOrder: 4,
      },
    ],
  });

  // First story call intentionally malformed JSON to test repair retry
  const badJson = "{not valid";
  const epic1Stories = JSON.stringify({
    stories: [
      {
        title: "Search products by keyword",
        asA: "shopper",
        iWant: "to search the product catalog by name or SKU",
        soThat: "I can locate items quickly",
        acceptanceCriteria: [
          { given: "products exist", when: "user enters 'laptop'", then: "matching items render" },
        ],
        storyPoints: 5,
        priority: "Must",
        linkedFeatureId: "F-001",
        linkedPhaseOrder: 3,
        dependencies: [],
        tasks: [
          { title: "Build search UI", estimateHours: 6, ownerRole: "Frontend" },
          { title: "Index product titles", estimateHours: 4, ownerRole: "Backend" },
        ],
      },
    ],
  });
  const epic2Stories = JSON.stringify({
    stories: [
      {
        title: "Submit checkout cart",
        asA: "shopper",
        iWant: "to review my cart and place an order",
        soThat: "items are shipped to me",
        acceptanceCriteria: [
          { given: "cart has 1+ items", when: "user clicks Place Order", then: "order record is created" },
        ],
        storyPoints: 8,
        priority: "Should",
        linkedFeatureId: "F-002",
        linkedPhaseOrder: 4,
        dependencies: ["US-001"],
        tasks: [{ title: "Create checkout endpoint", estimateHours: 8, ownerRole: "Backend" }],
      },
    ],
  });

  let ep1Attempts = 0;
  const calls = [];
  const generate = async (system, user) => {
    calls.push(user);
    if (user.includes("PROJECT_BRIEF:")) {
      return planResponse;
    }
    if (user.includes('"EP-001"')) {
      ep1Attempts += 1;
      return ep1Attempts === 1 ? badJson : epic1Stories;
    }
    return epic2Stories;
  };
  const backlog = await generateBacklogFromVersion({
    project: { name: "Acme Shop" },
    version: makeSampleVersion(),
    generate,
  });

  assert.equal(calls.length, 4);
  assert.ok(calls[0].includes("<<<"));
  assert.equal(backlog.source, "ai_suggested");
  assert.equal(backlog.epics.length, 2);
  assert.equal(backlog.epics[0].stories[0].id, "US-001");
  assert.equal(backlog.epics[0].stories[0].linkedPhaseName, "Frontend development");
  assert.equal(backlog.totals.totalEpics, 2);
  assert.equal(backlog.totals.totalStories, 2);
  assert.equal(backlog.totals.totalTasks, 3);
  assert.equal(backlog.totals.totalStoryPoints, 13);
  assert.equal(backlog.totals.totalEstimateHours, 18);
  assert.deepEqual(
    backlog.totals.pointsByPhase.map((p) => ({ order: p.phaseOrder, pts: p.storyPoints })),
    [
      { order: 3, pts: 5 },
      { order: 4, pts: 8 },
    ]
  );
  assert.equal(
    backlog.totals.prioritySplit.find((p) => p.priority === "Must").storyPoints,
    5
  );
});

test("R1 computeBacklogTotals accurately aggregates stories across phases and priorities", () => {
  const totals = computeBacklogTotals([
    {
      id: "EP-1",
      title: "Auth",
      stories: [
        { id: "US-1", storyPoints: 3, priority: "Must", linkedPhaseOrder: 3, linkedPhaseName: "FE", tasks: [{ estimateHours: 2.5 }] },
        { id: "US-2", storyPoints: 5, priority: "Could", linkedPhaseOrder: 3, linkedPhaseName: "FE", tasks: [{ estimateHours: 4.5 }] },
      ],
    },
  ]);
  assert.equal(totals.totalStoryPoints, 8);
  assert.equal(totals.totalEstimateHours, 7);
  assert.equal(totals.pointsByPhase[0].storyCount, 2);
  assert.equal(totals.pointsByPhase[0].storyPoints, 8);
});

test("R1 CSV and Markdown exports produce valid Jira, Linear, and Trello headers", () => {
  const sampleBacklog = {
    epics: [
      {
        id: "EP-001",
        title: 'Catalog, "Core"',
        description: "Core catalog work",
        priority: "Must",
        linkedFeatureIds: ["F-001"],
        linkedPhaseOrder: 3,
        stories: [
          {
            id: "US-001",
            title: "Filter items",
            asA: "user",
            iWant: "to filter products",
            soThat: "shopping is fast",
            acceptanceCriteria: [{ given: "items", when: "filter applied", then: "subset shown" }],
            storyPoints: 5,
            priority: "Must",
            linkedFeatureId: "F-001",
            linkedPhaseOrder: 3,
            linkedPhaseName: "Frontend development",
            dependencies: [],
            tasks: [{ id: "TK-001", title: "Filter UI", estimateHours: 3, ownerRole: "FE", status: "todo" }],
            status: "todo",
          },
        ],
      },
    ],
    totals: computeBacklogTotals([
      {
        id: "EP-001",
        title: 'Catalog, "Core"',
        stories: [{ storyPoints: 5, priority: "Must", linkedPhaseOrder: 3, linkedPhaseName: "Frontend development", tasks: [{ estimateHours: 3 }] }],
      },
    ]),
  };

  const jira = backlogToCsv(sampleBacklog, "jira");
  assert.ok(jira.startsWith("Issue Type,Summary,Description,Story Points,Priority,Epic Name,Epic Link,"));
  assert.ok(jira.includes('"Catalog, ""Core"""'));

  const linear = backlogToCsv(sampleBacklog, "linear");
  assert.ok(linear.startsWith("Title,Description,Priority,Estimate,Labels,Status,Parent Issue"));
  assert.ok(linear.includes("Urgent"));

  const trello = backlogToCsv(sampleBacklog, "trello");
  assert.ok(trello.startsWith("List,Card Name,Description,Labels,Checklist Items"));
  assert.ok(trello.includes("Frontend development"));

  const md = backlogToMarkdown(sampleBacklog, "ShopApp");
  assert.ok(md.includes("# Delivery Backlog — ShopApp"));
  assert.ok(md.includes("Given items, When filter applied, Then subset shown"));
});

test("R1 HTTP backlog endpoints enforce feature flags, RBAC, IDOR isolation, edits, reorder, and exports", async () => {
  // 1. Disabled feature flag returns 404
  await withServer({ featureFlags: { FEATURE_BACKLOG: false } }, async ({ base }) => {
    const flagsRes = await fetch(`${base}/api/features`);
    const flagsData = await flagsRes.json();
    assert.equal(flagsData.flags.FEATURE_BACKLOG, false);

    const { cookies } = await registerUser(base, {
      name: "Admin Flag",
      email: "flag@acme.test",
      workspaceName: "FlagCo",
    });
    const res = await fetch(`${base}/api/projects/507f1f77bcf86cd799439011/versions/507f1f77bcf86cd799439012/backlog`, {
      headers: { Cookie: cookies },
    });
    assert.equal(res.status, 404);
  });

  // 2. Enabled full lifecycle + IDOR + RBAC
  await withServer(
    {
      services: {
        generateBacklog: async ({ version }) =>
          generateBacklogFromVersion({
            project: { name: "Test" },
            version,
            generate: scripted([
              JSON.stringify({
                epics: [
                  {
                    id: "EP-001",
                    title: "Core Platform",
                    description: "Base scope",
                    priority: "Must",
                    linkedFeatureIds: ["F-001"],
                    linkedPhaseOrder: 3,
                  },
                ],
              }),
              JSON.stringify({
                stories: [
                  {
                    title: "User login",
                    asA: "customer",
                    iWant: "to log in",
                    soThat: "I see my dashboard",
                    acceptanceCriteria: [{ given: "account", when: "submit", then: "logged in" }],
                    storyPoints: 3,
                    priority: "Must",
                    linkedFeatureId: "F-001",
                    linkedPhaseOrder: 3,
                    tasks: [{ title: "Auth API", estimateHours: 4, ownerRole: "BE" }],
                  },
                  {
                    title: "Password reset",
                    asA: "customer",
                    iWant: "to reset password",
                    soThat: "I recover access",
                    acceptanceCriteria: [{ given: "email", when: "reset", then: "link sent" }],
                    storyPoints: 5,
                    priority: "Should",
                    linkedFeatureId: "F-001",
                    linkedPhaseOrder: 4,
                    tasks: [{ title: "Reset flow", estimateHours: 5, ownerRole: "BE" }],
                  },
                ],
              }),
            ]).generate,
          }),
      },
    },
    async ({ base, models }) => {
      const wsA = await registerUser(base, {
        name: "Admin A",
        email: "admina@r1.test",
        workspaceName: "Alpha",
      });
      const wsB = await registerUser(base, {
        name: "Admin B",
        email: "adminb@r1.test",
        workspaceName: "Beta",
      });

      // Create viewer in wsA
      const viewerRes = await fetch(`${base}/api/auth/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({
          name: "Viewer A",
          email: "viewa@r1.test",
          password: "Password123",
          role: "viewer",
        }),
      });
      assert.equal(viewerRes.status, 201);
      const viewerLogin = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "viewa@r1.test", password: "Password123" }),
      });
      const viewerCookies = formatCookieHeader(extractCookies(viewerLogin).jar);

      // Seed project + version in wsA directly
      const proj = await models.Project.create({
        workspaceId: wsA.data.user.workspaceId,
        name: "Portal",
        clientName: "Acme",
        status: "active",
      });
      const ver = await models.ProjectVersion.create({
        workspaceId: wsA.data.user.workspaceId,
        projectId: proj._id,
        versionNumber: 1,
        schemaVersion: 2,
        mode: "new_project",
        sourceText: "Build login.",
        result: makeSampleVersion().result,
      });
      await models.Project.updateOne({ _id: proj._id }, { $set: { currentVersionId: ver._id } });

      // Empty get returns { backlog: null }
      const emptyRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog`,
        { headers: { Cookie: wsA.cookies } }
      );
      assert.equal(emptyRes.status, 200);
      assert.equal((await emptyRes.json()).backlog, null);

      // Viewer cannot generate (403)
      const viewerGen = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/generate`,
        { method: "POST", headers: { "Content-Type": "application/json", Cookie: viewerCookies }, body: "{}" }
      );
      assert.equal(viewerGen.status, 403);

      // Admin A generates backlog
      const genRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/generate`,
        { method: "POST", headers: { "Content-Type": "application/json", Cookie: wsA.cookies }, body: "{}" }
      );
      assert.equal(genRes.status, 201);
      const genData = await genRes.json();
      assert.equal(genData.backlog.totals.totalStoryPoints, 8);
      assert.equal(genData.backlog.source, "ai_suggested");

      // Edit story updates points & recomputes totals
      const editRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/stories/US-001`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
          body: JSON.stringify({ storyPoints: 8, status: "in_progress" }),
        }
      );
      assert.equal(editRes.status, 200);
      const editData = await editRes.json();
      assert.equal(editData.backlog.totals.totalStoryPoints, 13);

      // Reorder story to phase 1 recalculates phase split
      const reorderRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/reorder`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
          body: JSON.stringify({ storyId: "US-001", targetPhaseOrder: 1 }),
        }
      );
      assert.equal(reorderRes.status, 200);
      const reorderData = await reorderRes.json();
      const phase1Bucket = reorderData.backlog.totals.pointsByPhase.find((p) => p.phaseOrder === 1);
      assert.equal(phase1Bucket.storyPoints, 8);

      // IDOR isolation: Workspace B gets 404 on GET, generate, edit, reorder, and export
      for (const reqSpec of [
        { method: "GET", url: `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog` },
        { method: "POST", url: `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/generate`, body: "{}" },
        { method: "PATCH", url: `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/stories/US-001`, body: JSON.stringify({ storyPoints: 1 }) },
        { method: "PATCH", url: `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/reorder`, body: JSON.stringify({ storyId: "US-001", targetPhaseOrder: 1 }) },
        { method: "GET", url: `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/export.csv` },
      ]) {
        const idorRes = await fetch(reqSpec.url, {
          method: reqSpec.method,
          headers: { "Content-Type": "application/json", Cookie: wsB.cookies },
          ...(reqSpec.body ? { body: reqSpec.body } : {}),
        });
        assert.equal(idorRes.status, 404, `Expected 404 IDOR block on ${reqSpec.method} ${reqSpec.url}`);
      }

      // Export CSV
      const expRes = await fetch(
        `${base}/api/projects/${proj._id}/versions/${ver._id}/backlog/export.csv?format=jira`,
        { headers: { Cookie: wsA.cookies } }
      );
      assert.equal(expRes.status, 200);
      const csvBody = await expRes.text();
      assert.ok(csvBody.includes("Issue Type,Summary"));
      assert.ok(csvBody.includes("User login"));
    }
  );
});
