import { test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { migrateAnalyses } from "../scripts/migrate-analyses.js";

function createInMemoryCollection(initialDocs = []) {
  const docs = initialDocs.map((doc) => ({
    _id: doc._id || new mongoose.Types.ObjectId(),
    createdAt: doc.createdAt || new Date(),
    updatedAt: doc.updatedAt || new Date(),
    ...doc,
  }));

  function matches(doc, query = {}) {
    return Object.entries(query).every(([key, value]) => {
      if (value && typeof value === "object" && value instanceof mongoose.Types.ObjectId) {
        return String(doc[key]) === String(value);
      }
      return String(doc[key]) === String(value);
    });
  }

  function makeCursor(items) {
    let list = [...items];
    return {
      sort(spec) {
        const [[field, dir]] = Object.entries(spec);
        list.sort((a, b) => (a[field] > b[field] ? dir : a[field] < b[field] ? -dir : 0));
        return this;
      },
      lean: async () => list.map((d) => ({ ...d })),
    };
  }

  return {
    docs,
    find(query = {}) {
      return makeCursor(docs.filter((d) => matches(d, query)));
    },
    async findById(id) {
      const found = docs.find((d) => String(d._id) === String(id)) || null;
      return found ? { ...found, lean: async () => ({ ...found }) } : { lean: async () => null };
    },
    findOne(query = {}) {
      const found = docs.find((d) => matches(d, query)) || null;
      if (!found) {
        const res = null;
        return Object.assign(Promise.resolve(res), {
          sort() {
            return { lean: async () => null };
          },
          lean: async () => null,
        });
      }
      const res = { ...found };
      return Object.assign(Promise.resolve(res), {
        sort() {
          return { lean: async () => ({ ...found }) };
        },
        lean: async () => ({ ...found }),
      });
    },
    async create(data) {
      const created = {
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      docs.push(created);
      return { ...created, toObject: () => ({ ...created }) };
    },
    async updateOne(query, update) {
      const found = docs.find((d) => matches(d, query));
      if (found && update.$set) {
        Object.assign(found, update.$set);
      }
      return { modifiedCount: found ? 1 : 0 };
    },
  };
}

test("migrateAnalyses wraps legacy analyses into Projects and v1 ProjectVersions idempotently", async () => {
  const analysisId1 = new mongoose.Types.ObjectId();
  const analysisId2 = new mongoose.Types.ObjectId();

  const AnalysisModel = createInMemoryCollection([
    {
      _id: analysisId1,
      title: "Booking App",
      sourceText: "Clients need online booking.",
      result: {
        objectives: ["Allow online appointments"],
        features: [{ name: "Booking", priority: "Must", sourceQuote: "online booking" }],
        technicalRequirements: [],
        stackSuggestions: [],
        milestones: [],
        clarificationQuestions: [],
      },
    },
    {
      _id: analysisId2,
      title: "CRM Portal",
      sourceText: "Manage leads and deals.",
      result: {
        objectives: ["Track sales leads"],
        features: [],
        technicalRequirements: [],
        stackSuggestions: [],
        milestones: [],
        clarificationQuestions: [],
      },
    },
  ]);

  const WorkspaceModel = createInMemoryCollection();
  const ProjectModel = createInMemoryCollection();
  const ProjectVersionModel = createInMemoryCollection();
  const quietLogger = { info() {} };

  const firstRun = await migrateAnalyses({
    AnalysisModel,
    WorkspaceModel,
    ProjectModel,
    ProjectVersionModel,
    logger: quietLogger,
  });

  assert.equal(firstRun.total, 2);
  assert.equal(firstRun.createdProjects, 2);
  assert.equal(firstRun.createdVersions, 2);
  assert.equal(firstRun.linkedAnalyses, 2);
  assert.equal(WorkspaceModel.docs.length, 1);
  assert.equal(ProjectModel.docs.length, 2);
  assert.equal(ProjectVersionModel.docs.length, 2);
  assert.equal(ProjectVersionModel.docs[0].schemaVersion, 1);
  assert.equal(ProjectVersionModel.docs[0].result.schemaVersion, 1);
  assert.equal(ProjectVersionModel.docs[0].mode, "legacy_import");
  assert.equal(ProjectModel.docs[0].existingFeatures[0].name, "Booking");
  assert.ok(ProjectModel.docs[0].currentVersionId);

  const secondRun = await migrateAnalyses({
    AnalysisModel,
    WorkspaceModel,
    ProjectModel,
    ProjectVersionModel,
    logger: quietLogger,
  });

  assert.equal(secondRun.total, 2);
  assert.equal(secondRun.createdProjects, 0);
  assert.equal(secondRun.createdVersions, 0);
  assert.equal(secondRun.linkedAnalyses, 0);
  assert.equal(secondRun.skipped, 2);
  assert.equal(WorkspaceModel.docs.length, 1);
  assert.equal(ProjectModel.docs.length, 2);
  assert.equal(ProjectVersionModel.docs.length, 2);
});

test("migrateAnalyses handles empty analyses collection gracefully", async () => {
  const result = await migrateAnalyses({
    AnalysisModel: createInMemoryCollection(),
    WorkspaceModel: createInMemoryCollection(),
    ProjectModel: createInMemoryCollection(),
    ProjectVersionModel: createInMemoryCollection(),
    logger: { info() {} },
  });
  assert.equal(result.total, 0);
  assert.equal(result.createdProjects, 0);
});
