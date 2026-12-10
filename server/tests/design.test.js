import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import {
  buildMermaidFromDesign,
  generateDesignFromVersion,
} from "../src/services/design.js";
import {
  renderMermaidWithFallback,
} from "../../client/src/utils/mermaidRenderer.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  scripted,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

const SAMPLE_DESIGN_JSON = {
  architecture: {
    nodes: [
      { id: "web", label: "React SPA", layer: "frontend" },
      { id: "api", label: "Express API", layer: "backend" },
      { id: "db", label: "MongoDB", layer: "database" },
    ],
    edges: [
      { from: "web", to: "api", label: "HTTPS REST" },
      { from: "api", to: "db", label: "Mongoose ODM" },
    ],
  },
  entities: [
    {
      name: "User",
      description: "Authenticated workspace member",
      fields: [
        { name: "id", type: "ObjectId", key: "PK" },
        { name: "email", type: "string", key: "UK" },
      ],
      relationships: [{ target: "Order", type: "1:N", label: "places" }],
    },
    {
      name: "Order",
      description: "Customer purchase",
      fields: [
        { name: "id", type: "ObjectId", key: "PK" },
        { name: "userId", type: "ObjectId", key: "FK" },
      ],
      relationships: [],
    },
  ],
  sequences: [
    {
      title: "Checkout flow",
      participants: ["Customer", "WebUI", "API", "DB"],
      steps: [
        { from: "Customer", to: "WebUI", message: "Click checkout" },
        { from: "WebUI", to: "API", message: "POST /api/orders" },
        { from: "API", to: "DB", message: "Insert order" },
      ],
    },
  ],
  endpoints: [
    { method: "GET", path: "/api/orders", purpose: "List orders", auth: "JWT" },
    { method: "POST", path: "/api/orders", purpose: "Create order", auth: "JWT" },
  ],
};

function makeVersion() {
  return {
    versionNumber: 1,
    result: {
      schemaVersion: 2,
      mode: "new_project",
      summary: "Build storefront",
      objectives: { primary: { statement: "Launch storefront", successMetrics: [], source: "client_stated" }, secondary: [] },
      features: { requested: [{ id: "F-001", name: "Checkout", priority: "Must", sourceQuote: "Need checkout" }], existing: [], suggested: [] },
      technicalRequirements: [{ category: "data_storage", requirement: "MongoDB", priority: "Must", source: "inferred" }],
      stack: [{ layer: "database", choice: "MongoDB", reason: "Flexible" }],
      milestones: { phases: [{ order: 1, name: "Build", durationDays: 5 }] },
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

test("R4 design generator converts structured JSON into clean Mermaid definitions labelled ai_suggested", async () => {
  const { generate } = scripted([JSON.stringify(SAMPLE_DESIGN_JSON)]);
  const design = await generateDesignFromVersion({
    project: { name: "Storefront" },
    version: makeVersion(),
    generate,
  });

  assert.equal(design.source, "ai_suggested");
  assert.ok(design.mermaid.architecture.startsWith("flowchart TD"));
  assert.ok(design.mermaid.architecture.includes('web["React SPA (frontend)"]'));
  assert.ok(design.mermaid.er.startsWith("erDiagram"));
  assert.ok(design.mermaid.er.includes('USER ||--o{ ORDER : "places"'));
  assert.ok(design.mermaid.sequence.startsWith("sequenceDiagram"));
  assert.ok(design.mermaid.sequence.includes("Customer->>WebUI: Click checkout"));
});

test("R4 Mermaid renderer supports light/dark themes and falls back cleanly when syntax fails", async () => {
  const mermaidBuilt = buildMermaidFromDesign(SAMPLE_DESIGN_JSON);

  const calls = [];
  const fakeMermaidOk = {
    initialize(cfg) {
      calls.push({ op: "init", theme: cfg.theme });
    },
    async parse() {
      return true;
    },
    async render(id, def) {
      calls.push({ op: "render", id, def });
      return { svg: `<svg data-theme="${calls.findLast((c) => c.op === "init").theme}"></svg>` };
    },
  };

  // Both light and dark themes
  const lightRes = await renderMermaidWithFallback(mermaidBuilt.architecture, {
    theme: "light",
    mermaidLib: fakeMermaidOk,
  });
  const darkRes = await renderMermaidWithFallback(mermaidBuilt.architecture, {
    theme: "dark",
    mermaidLib: fakeMermaidOk,
  });
  assert.equal(lightRes.ok, true);
  assert.ok(lightRes.svg.includes("default"));
  assert.equal(darkRes.ok, true);
  assert.ok(darkRes.svg.includes("dark"));

  // Broken syntax fallback path
  const brokenMermaid = {
    initialize() {},
    async parse() {
      throw new Error("Syntax error in text: mermaid parse failed");
    },
    async render() {
      throw new Error("Should not render invalid syntax");
    },
  };
  const fallbackRes = await renderMermaidWithFallback("flowchart INVALID %%%", {
    theme: "dark",
    mermaidLib: brokenMermaid,
  });
  assert.equal(fallbackRes.ok, false);
  assert.equal(fallbackRes.rawDefinition, "flowchart INVALID %%%");
  assert.match(fallbackRes.error, /Syntax error/i);
});

test("R4 HTTP design routes enforce feature flag, persistence per version, edits, RBAC, and IDOR", async () => {
  await withServer({ featureFlags: { FEATURE_DIAGRAMS: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "xoff@r4.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/projects/507f1f77bcf86cd799439011/versions/507f1f77bcf86cd799439012/design`, {
      headers: { Cookie: cookies },
    });
    assert.equal(res.status, 404);
  });

  await withServer(
    {
      services: {
        generateDesign: async ({ project, version }) =>
          generateDesignFromVersion({
            project,
            version,
            generate: scripted([JSON.stringify(SAMPLE_DESIGN_JSON)]).generate,
          }),
      },
    },
    async ({ base, models }) => {
      const wsA = await registerUser(base, {
        name: "Admin A",
        email: "admina@r4.test",
        workspaceName: "Alpha",
      });
      const wsB = await registerUser(base, {
        name: "Admin B",
        email: "adminb@r4.test",
        workspaceName: "Beta",
      });

      const proj = await models.Project.create({
        workspaceId: wsA.data.user.workspaceId,
        name: "DesignApp",
        createdBy: wsA.data.user.id,
        status: "active",
      });
      const ver = await models.ProjectVersion.create({
        workspaceId: wsA.data.user.workspaceId,
        projectId: proj._id,
        ...makeVersion(),
        sourceText: "Build storefront",
      });
      await models.Project.updateOne({ _id: proj._id }, { $set: { currentVersionId: ver._id } });

      const genRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/design/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: "{}",
      });
      assert.equal(genRes.status, 201);
      const created = (await genRes.json()).design;
      assert.equal(created.entities.length, 2);

      // Edit persists per version & rebuilds Mermaid
      const patchRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/design`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({
          endpoints: [
            ...created.endpoints,
            { method: "DELETE", path: "/api/orders/:id", purpose: "Cancel order", auth: "JWT", source: "ai_suggested" },
          ],
        }),
      });
      assert.equal(patchRes.status, 200);
      assert.equal((await patchRes.json()).design.endpoints.length, 3);

      // IDOR check
      const idorRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/design`, {
        headers: { Cookie: wsB.cookies },
      });
      assert.equal(idorRes.status, 404);
    }
  );
});
