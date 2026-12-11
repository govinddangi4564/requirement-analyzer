import { test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { Workspace } from "../src/models/Workspace.js";
import { User } from "../src/models/User.js";
import { RefreshToken } from "../src/models/RefreshToken.js";
import { Project } from "../src/models/Project.js";
import { ProjectVersion } from "../src/models/ProjectVersion.js";
import { Asset } from "../src/models/Asset.js";
import { AuditLog } from "../src/models/AuditLog.js";
import { ShareLink } from "../src/models/ShareLink.js";
import { Analysis } from "../src/models/Analysis.js";
import { ensureSafePartialIndexes } from "../src/config/db.js";

const oid = () => new mongoose.Types.ObjectId();

test("Workspace model validates valid data and rejects invalid slug", () => {
  const valid = new Workspace({ name: "Acme Studio", slug: "acme-studio" });
  assert.equal(valid.validateSync(), undefined);

  const invalid = new Workspace({ name: "Acme", slug: "Invalid Slug!" });
  assert.ok(invalid.validateSync()?.errors?.slug);
});

test("User model validates role enum and email format", () => {
  const valid = new User({
    name: "Priya Sharma",
    email: "priya@example.com",
    passwordHash: "$2b$12$hash",
    role: "manager",
    workspaceId: oid(),
  });
  assert.equal(valid.validateSync(), undefined);

  const badEmail = new User({
    name: "Priya",
    email: "not-an-email",
    passwordHash: "hash",
    role: "analyst",
    workspaceId: oid(),
  });
  assert.ok(badEmail.validateSync()?.errors?.email);

  const badRole = new User({
    name: "Priya",
    email: "priya@example.com",
    passwordHash: "hash",
    role: "superadmin",
    workspaceId: oid(),
  });
  assert.ok(badRole.validateSync()?.errors?.role);
});

test("RefreshToken model enforces required fields", () => {
  const valid = new RefreshToken({
    userId: oid(),
    workspaceId: oid(),
    tokenHash: "abc123",
    familyId: "fam-1",
    expiresAt: new Date(Date.now() + 86400000),
  });
  assert.equal(valid.validateSync(), undefined);

  const missing = new RefreshToken({});
  const err = missing.validateSync();
  assert.ok(err?.errors?.userId);
  assert.ok(err?.errors?.tokenHash);
  assert.ok(err?.errors?.familyId);
  assert.ok(err?.errors?.expiresAt);
});

test("Project model validates budget ranges, currency, clientEmail, and existingFeatures", () => {
  const valid = new Project({
    workspaceId: oid(),
    name: "Clinic Portal",
    clientName: "Dr. Rao",
    clientEmail: "rao@clinic.example",
    budget: {
      min: 200000,
      max: 350000,
      currency: "INR",
      flexibility: "flexible",
      paymentModel: "fixed_price",
      status: "provided",
    },
    existingFeatures: [{ featureId: "F-001", name: "Appointment booking", status: "delivered" }],
    tags: ["healthcare", "web"],
  });
  assert.equal(valid.validateSync(), undefined);

  const invertedBudget = new Project({
    workspaceId: oid(),
    name: "Clinic Portal",
    budget: { min: 500000, max: 100000, currency: "INR", status: "provided" },
  });
  assert.ok(invertedBudget.validateSync()?.errors?.["budget.max"]);

  const badEmail = new Project({
    workspaceId: oid(),
    name: "Clinic Portal",
    clientEmail: "invalid-email",
  });
  assert.ok(badEmail.validateSync()?.errors?.clientEmail);
});

test("Project defines workspace+updatedAt and text search indexes", () => {
  const indexes = Project.schema.indexes();
  const hasWorkspaceUpdated = indexes.some(
    ([fields]) => fields.workspaceId === 1 && fields.updatedAt === -1
  );
  const hasTextIndex = indexes.some(
    ([fields]) => fields.name === "text" && fields.clientName === "text"
  );
  assert.equal(hasWorkspaceUpdated, true);
  assert.equal(hasTextIndex, true);
});

test("ProjectVersion validates schemaVersion, mode, and versionNumber", () => {
  const valid = new ProjectVersion({
    projectId: oid(),
    workspaceId: oid(),
    versionNumber: 1,
    schemaVersion: 2,
    mode: "new_project",
    sourceText: "Need an inventory portal.",
    result: { schemaVersion: 2 },
    createdBy: oid(),
  });
  assert.equal(valid.validateSync(), undefined);

  const badVersion = new ProjectVersion({
    projectId: oid(),
    workspaceId: oid(),
    versionNumber: 0,
    schemaVersion: 3,
    mode: "invalid_mode",
    sourceText: "abc",
    result: {},
  });
  const err = badVersion.validateSync();
  assert.ok(err?.errors?.versionNumber);
  assert.ok(err?.errors?.schemaVersion);
  assert.ok(err?.errors?.mode);
});

test("Asset validates kind, URL safety, and enums", () => {
  const validLink = new Asset({
    projectId: oid(),
    workspaceId: oid(),
    type: "figma_link",
    kind: "link",
    originalName: "Figma Design",
    storageProvider: "external_link",
    url: "https://www.figma.com/file/123",
  });
  assert.equal(validLink.validateSync(), undefined);

  const unsafeLink = new Asset({
    projectId: oid(),
    workspaceId: oid(),
    type: "figma_link",
    kind: "link",
    originalName: "XSS Link",
    storageProvider: "external_link",
    url: "javascript:alert(1)",
  });
  assert.ok(unsafeLink.validateSync()?.errors?.url);
});

test("AuditLog, ShareLink, and legacy Analysis validate cleanly", () => {
  const log = new AuditLog({ action: "auth.login", workspaceId: oid(), userId: oid() });
  assert.equal(log.validateSync(), undefined);

  const share = new ShareLink({
    projectId: oid(),
    workspaceId: oid(),
    tokenHash: "sha256hash",
    createdBy: oid(),
  });
  assert.equal(share.validateSync(), undefined);

  const legacy = new Analysis({
    title: "Legacy Brief",
    sourceText: "Build a dashboard",
    result: { objectives: [] },
  });
  assert.equal(legacy.validateSync(), undefined);
});

test("Project and ProjectVersion omit legacyAnalysisId by default and use partialFilterExpression", () => {
  const proj = new Project({ workspaceId: oid(), name: "No Null Legacy Id" });
  const ver = new ProjectVersion({
    projectId: oid(),
    workspaceId: oid(),
    versionNumber: 1,
    sourceText: "Scope text",
    result: {},
  });
  assert.equal(proj.legacyAnalysisId, undefined);
  assert.equal(ver.legacyAnalysisId, undefined);

  const projLegacyIdx = Project.schema
    .indexes()
    .find(([fields]) => fields.legacyAnalysisId === 1);
  const verLegacyIdx = ProjectVersion.schema
    .indexes()
    .find(([fields]) => fields.legacyAnalysisId === 1);

  assert.deepEqual(projLegacyIdx[1].partialFilterExpression, {
    legacyAnalysisId: { $type: "objectId" },
  });
  assert.equal(projLegacyIdx[1].sparse, undefined);
  assert.deepEqual(verLegacyIdx[1].partialFilterExpression, {
    legacyAnalysisId: { $type: "objectId" },
  });
  assert.equal(verLegacyIdx[1].sparse, undefined);
});

test("ensureSafePartialIndexes drops sparse legacyAnalysisId_1 and builds partial ObjectId index", async () => {
  const dropped = [];
  const created = [];
  const fakeConnection = {
    db: {
      collection(name) {
        return {
          async indexes() {
            return [{ name: "legacyAnalysisId_1", key: { legacyAnalysisId: 1 }, unique: true, sparse: true }];
          },
          async dropIndex(idxName) {
            dropped.push({ name, idxName });
          },
          async createIndex(keys, opts) {
            created.push({ name, keys, opts });
          },
        };
      },
    },
  };

  await ensureSafePartialIndexes(fakeConnection);
  assert.equal(dropped.length, 2);
  assert.equal(created.length, 2);
  assert.deepEqual(created[0].opts.partialFilterExpression, {
    legacyAnalysisId: { $type: "objectId" },
  });
});
