import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import {
  allocateScheduleAmounts,
  calculateProjectPricing,
  formatMoney,
  fromMinorUnits,
  percentOfMinor,
  toMinorUnits,
  validatePaymentSchedulePercentages,
} from "../src/services/pricing.js";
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

test("R2 money minor-unit math, rounding, and INR/USD/EUR/GBP formatting are exact", () => {
  assert.equal(toMinorUnits(1234.56), 123456);
  assert.equal(toMinorUnits(19.99), 1999);
  assert.equal(fromMinorUnits(1999), 19.99);
  // Half-up / standard rounding check for tax & GST percentages
  assert.equal(percentOfMinor(10005, 18), 1801); // 100.05 * 18% = 18.009 -> 18.01

  // Schedule allocation always sums strictly to totalMinor without losing 1 paise/cent
  const tranches = allocateScheduleAmounts(
    [
      { order: 1, name: "T1", percentage: 33.33 },
      { order: 2, name: "T2", percentage: 33.33 },
      { order: 3, name: "T3", percentage: 33.34 },
    ],
    100000
  );
  assert.equal(
    tranches.reduce((sum, t) => sum + t.amountMinor, 0),
    100000
  );

  // Payment validation must reject totals != 100
  assert.equal(validatePaymentSchedulePercentages([{ name: "A", percentage: 60 }, { name: "B", percentage: 30 }]).valid, false);
  assert.equal(validatePaymentSchedulePercentages([{ name: "A", percentage: 60 }, { name: "B", percentage: 40 }]).valid, true);

  assert.match(formatMoney(12500000, "INR"), /₹/);
  assert.match(formatMoney(125000, "USD"), /\$/);
  assert.match(formatMoney(125000, "EUR"), /€/);
  assert.match(formatMoney(125000, "GBP"), /£/);
});

test("R2 pricing engine matches hand-calculated totals, respects Lean <= Standard <= Premium, and compares budget", () => {
  const project = {
    name: "Shop",
    budget: {
      amount: 100000,
      currency: "INR",
      flexibility: "fixed",
      paymentModel: "fixed_price",
      status: "provided",
    },
  };
  const version = {
    result: {
      schemaVersion: 2,
      mode: "new_project",
      features: {
        requested: [
          { id: "F-001", name: "Login", priority: "Must" },
          { id: "F-002", name: "Wishlist", priority: "Should" },
        ],
        existing: [],
        suggested: [
          { id: "S-001", name: "Dark Mode", effortDays: 2, decision: "pending" },
        ],
      },
      milestones: {
        phases: [
          { order: 1, name: "Discovery", durationDays: 2, ownerRole: "PM", tasks: [{ title: "Brief", effortPersonDays: 2 }] },
          { order: 3, name: "Frontend", durationDays: 4, ownerRole: "Frontend", tasks: [{ title: "UI", effortPersonDays: 4 }] },
        ],
      },
    },
  };
  const rateCards = [
    { role: "PM", billingUnit: "daily", hoursPerDay: 8, rateMinor: toMinorUnits(8000), currency: "INR", isDefault: false },
    { role: "Frontend", billingUnit: "hourly", hoursPerDay: 8, rateMinor: toMinorUnits(1250), currency: "INR", isDefault: true }, // 1250 * 8 = 10000/day
  ];

  // Hand calculation:
  // Discovery: 2 * 8000 = 16000
  // Frontend: 4 * 10000 = 40000
  // Standard Base = 56000 INR = 5600000 minor
  // Contingency 10% = 5600 INR
  // PreDiscount = 61600
  // Discount 5% of 61600 = 3080 -> Taxable = 58520
  // Tax 18% of 58520 = 10533.60 -> Total = 69053.60 INR = 6905360 minor
  const out = calculateProjectPricing({
    project,
    version,
    rateCards,
    currency: "INR",
    contingencyPercent: 10,
    discountPercent: 5,
    taxPercent: 18,
    activeScenario: "standard",
  });

  const std = out.scenarios.find((s) => s.key === "standard");
  const lean = out.scenarios.find((s) => s.key === "lean_mvp");
  const prem = out.scenarios.find((s) => s.key === "premium");

  assert.equal(std.baseCostMinor, 5600000);
  assert.equal(std.contingencyMinor, 560000);
  assert.equal(std.discountMinor, 308000);
  assert.equal(std.taxMinor, 1053360);
  assert.equal(std.totalMinor, 6905360);
  assert.equal(std.budgetFit.feasibility, "within_budget");
  assert.equal(std.budgetFit.gapMinor, 10000000 - 6905360);

  assert.ok(lean.totalMinor <= std.totalMinor);
  assert.ok(std.totalMinor <= prem.totalMinor);
  assert.equal(lean.excludedFeatures.some((f) => f.id === "F-002"), true);
  assert.equal(prem.addedFeatures.some((f) => f.id === "S-001"), true);
  assert.equal(
    out.paymentSchedule.reduce((sum, p) => sum + p.amountMinor, 0),
    std.totalMinor
  );
});

test("R2 HTTP rate cards & pricing enforce feature flags, admin/manager RBAC, schedule sum 100%, and IDOR", async () => {
  await withServer({ featureFlags: { FEATURE_PRICING: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "poff@r2.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/rate-cards`, { headers: { Cookie: cookies } });
    assert.equal(res.status, 404);
  });

  await withServer({}, async ({ base, models }) => {
    const wsA = await registerUser(base, {
      name: "Admin A",
      email: "admina@r2.test",
      workspaceName: "Alpha",
    });
    const wsB = await registerUser(base, {
      name: "Admin B",
      email: "adminb@r2.test",
      workspaceName: "Beta",
    });

    // Analyst cannot manage rate cards (admin/manager only per R2 spec)
    const analystCreate = await fetch(`${base}/api/auth/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
      body: JSON.stringify({
        name: "Analyst A",
        email: "analysta@r2.test",
        password: "Password123",
        role: "analyst",
      }),
    });
    const analystCreated = await analystCreate.json();
    const analystLogin = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "analysta@r2.test", password: "Password123" }),
    });
    const analystCookies = formatCookieHeader(extractCookies(analystLogin).jar);

    const forbiddenRate = await fetch(`${base}/api/rate-cards`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: analystCookies },
      body: JSON.stringify({ role: "Backend", billingUnit: "daily", rate: 10000, currency: "INR" }),
    });
    assert.equal(forbiddenRate.status, 403);

    // Admin A creates rate cards
    const rcRes = await fetch(`${base}/api/rate-cards`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
      body: JSON.stringify({
        role: "Engineer",
        billingUnit: "daily",
        rate: 10000,
        currency: "INR",
        isDefault: true,
      }),
    });
    assert.equal(rcRes.status, 201);
    const createdRc = await rcRes.json();

    // Workspace B cannot update or delete Workspace A rate card (IDOR -> 404)
    const idorRc = await fetch(`${base}/api/rate-cards/${createdRc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: wsB.cookies },
      body: JSON.stringify({ rate: 1 }),
    });
    assert.equal(idorRc.status, 404);

    // Seed project + version in wsA assigned to analystA
    const proj = await models.Project.create({
      workspaceId: wsA.data.user.workspaceId,
      name: "Billing Portal",
      clientName: "FinCo",
      createdBy: wsA.data.user.id,
      assignedUserIds: [analystCreated.user?.id || analystCreated.id].filter(Boolean),
      budget: { amount: 150000, currency: "INR", flexibility: "fixed", paymentModel: "fixed_price", status: "provided" },
      status: "active",
    });
    const ver = await models.ProjectVersion.create({
      workspaceId: wsA.data.user.workspaceId,
      projectId: proj._id,
      versionNumber: 1,
      schemaVersion: 2,
      mode: "new_project",
      sourceText: "Build portal",
      result: {
        schemaVersion: 2,
        mode: "new_project",
        features: { requested: [{ id: "F-001", name: "Dashboard", priority: "Must" }], existing: [], suggested: [] },
        milestones: { phases: [{ order: 1, name: "Build", durationDays: 5, ownerRole: "Engineer" }] },
      },
    });
    await models.Project.updateOne({ _id: proj._id }, { $set: { currentVersionId: ver._id } });

    // Calculate pricing (analyst is allowed on project pricing)
    const calcRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/pricing/calculate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: analystCookies },
      body: JSON.stringify({ currency: "INR", contingencyPercent: 10, taxPercent: 0 }),
    });
    assert.equal(calcRes.status, 201);
    const calcData = await calcRes.json();
    assert.equal(calcData.pricing.scenarios.find((s) => s.key === "standard").totalMinor, 5500000);

    // Invalid schedule sum (!= 100%) returns 400
    const badSchedRes = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/pricing`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: analystCookies },
      body: JSON.stringify({ paymentSchedule: [{ name: "Half", percentage: 50 }] }),
    });
    assert.equal(badSchedRes.status, 400);

    // IDOR isolation on pricing
    const idorPricing = await fetch(`${base}/api/projects/${proj._id}/versions/${ver._id}/pricing`, {
      headers: { Cookie: wsB.cookies },
    });
    assert.equal(idorPricing.status, 404);
  });
});
