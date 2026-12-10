import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import express from "express";
import { createApp } from "../server/src/app.js";
import { createMemoryModels } from "../server/tests/helpers.js";

process.env.JWT_SECRET =
  process.env.JWT_SECRET || "e2e-test-jwt-secret-key-min-32-chars-ok";
process.env.ASSET_SIGNING_SECRET =
  process.env.ASSET_SIGNING_SECRET || "e2e-asset-signing-secret";
process.env.NODE_ENV = "development";

const port = Number(process.env.E2E_PORT || 4173);
const distDir = path.resolve(process.cwd(), "client/dist");

const models = createMemoryModels();

const mockServices = {
  analyze: async (sourceText, opts = {}) => {
    const cleanQuote =
      String(sourceText || "")
        .trim()
        .slice(0, 70) || "Build a customer portal.";
    const isCr = opts.mode === "change_request";
    opts.onProgress?.("extracting", "Extracting objectives & features...");
    opts.onProgress?.("planning", "Computing delivery plan...");
    opts.onTokenUsage?.({ promptTokens: 120, outputTokens: 240, totalTokens: 360 });
    return {
      schemaVersion: 2,
        mode: isCr ? "change_request" : "new_project",
        summary: isCr
          ? "Change request brief adding notification alerts on top of the customer portal MVP."
          : "New project brief for a multi-tenant customer portal with role-based access and reporting.",
        objectives: {
          primary: {
            statement:
              "Launch the customer portal MVP within 18 days with 95% onboarding completion.",
            successMetrics: ["95% onboarding completion", "< 2s dashboard response"],
            source: "client_stated",
          },
          secondary: [
            { statement: "Automate client invoice delivery", source: "inferred" },
          ],
        },
        features: {
          requested: [
            {
              id: isCr ? "F-002" : "F-001",
              name: isCr ? "Slack Invoice Alerts" : "Customer Portal & Login",
              description: isCr
                ? "Notify workspace channels when new invoices are exported."
                : "Authenticated portal with invoicing and dashboard views.",
              priority: "Must",
              sourceQuote: cleanQuote,
              relation: isCr ? "extension_of_existing" : "new",
              relatedExistingFeatureId: null,
              acceptanceCriteria: ["Verified end-to-end delivery flow"],
            },
          ],
          existing: (opts.project?.existingFeatures || []).map((f, i) => ({
            id: f.id || `EX-${i + 1}`,
            name: f.name,
            status: f.status || "planned",
            notes: f.notes || "",
          })),
          suggested: [
            {
              id: "S-001",
              name: "Audit History Export",
              description: "Downloadable CSV audit logs.",
              businessValue: "Compliance traceability",
              userStories: ["As an admin I want CSV audit export"],
              acceptanceCriteria: ["Downloads valid CSV"],
              complexity: "S",
              effortDays: 2,
              dependencies: [],
              risks: [],
              decision: "pending",
            },
          ],
        },
        impactOnExisting: isCr
          ? [
              {
                existingFeatureId: "F-001",
                impact: "Adds webhook notification trigger to invoice export service.",
                risk: "low",
              },
            ]
          : [],
        technicalRequirements: [
          {
            category: "security",
            requirement: "Enforce workspace-isolated JWT authentication and RBAC.",
            rationale: "Prevent cross-tenant data access.",
            priority: "Must",
            source: "inferred",
          },
        ],
        stack: [
          { layer: "frontend", choice: "React 18 + Vite", reason: "Interactive SPA", alternatives: ["Next.js"] },
          { layer: "backend", choice: "Node 22 + Express", reason: "Fast REST + SSE", alternatives: ["Fastify"] },
        ],
        milestones: {
          phases: [
            {
              order: 1,
              name: "Discovery and requirement sign-off",
              description: "Finalize scope",
              durationDays: 2,
              startDay: 1,
              endDay: 2,
              dependsOn: [0],
              deliverables: ["Signed brief"],
              tasks: [{ title: "Kickoff workshop", effortPersonDays: 2 }],
              ownerRole: "PM",
              acceptanceCriteria: ["Stakeholder sign-off"],
              risks: [],
              clientDependencies: [],
            },
            {
              order: 2,
              name: "Frontend development",
              description: "Build React UI workflows",
              durationDays: 6,
              startDay: 3,
              endDay: 8,
              dependsOn: [1],
              deliverables: ["Responsive web app"],
              tasks: [{ title: "Portal UI views", effortPersonDays: 6 }],
              ownerRole: "Frontend Engineer",
              acceptanceCriteria: ["Responsive WCAG AA views"],
              risks: [],
              clientDependencies: [],
            },
          ],
          assumedTeam: [{ role: "Full-stack Engineer", count: 1 }],
          totalDurationDays: 8,
          totalEffortPersonDays: 8,
          frontendSummary: "Frontend work completed in 6 days",
        },
        assetRequests: [
          { id: "AR-001", type: "logo", reason: "Header branding", necessity: "required", status: "requested" },
        ],
        budgetAnalysis: {
          stated: "INR 800000",
          estimatedRange: "INR 450000 - INR 650000",
          feasibility: "feasible",
          notes: "Budget aligns with MVP estimate.",
        },
        risks: [
          { risk: "Delayed brand assets", likelihood: "medium", impact: "low", mitigation: "Use placeholder tokens" },
        ],
        assumptions: ["API credentials supplied before QA phase."],
        clarifications: [
          {
            id: "C-001",
            question: "Which payment gateway is required?",
            category: "integrations",
            whyItMatters: "Impacts checkout scope",
            severity: "important",
            suggestedDefault: "Razorpay",
            status: "open",
            answer: "",
          },
        ],
        confidence: { score: 0.9, reasons: ["Clear client brief"] },
        validationWarnings: [],
    };
  },

  askBrief: async ({ question }) => {
    const q = String(question || "").toLowerCase();
    if (q.includes("rocket") || q.includes("ceo") || q.includes("color")) {
      return {
        content: "That detail is not stated in the current project brief.",
        citations: [],
        notFoundInBrief: true,
        suggestedClarification: `Please clarify: ${question}`,
        tokenUsage: { promptTokens: 30, outputTokens: 20, totalTokens: 50 },
      };
    }
    return {
      content: "The primary objective is to launch the customer portal MVP within 18 days, with Frontend work completed in 6 days.",
      citations: [
        { tab: "brief", section: "objectives", label: "Primary Objective" },
        { tab: "brief", section: "milestones", label: "Milestones (Frontend 6d)" },
      ],
      notFoundInBrief: false,
      suggestedClarification: "",
      tokenUsage: { promptTokens: 40, outputTokens: 35, totalTokens: 75 },
    };
  },
};

const app = createApp({
  models,
  rateLimits: { disabled: true },
  corsOrigin: `http://127.0.0.1:${port},http://localhost:${port}`,
  services: mockServices,
});

const rootApp = express();

if (fs.existsSync(distDir)) {
  rootApp.use(express.static(distDir));
  rootApp.get(/^\/(?!api(?:\/|$)).*/, (req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

rootApp.use(app);

const server = http.createServer(rootApp);
server.listen(port, "127.0.0.1", () => {
  console.log(`E2E mock server listening on http://127.0.0.1:${port}`);
});
