import { pathToFileURL } from "node:url";
import { Analysis } from "../src/models/Analysis.js";
import { Workspace } from "../src/models/Workspace.js";
import { Project } from "../src/models/Project.js";
import { ProjectVersion } from "../src/models/ProjectVersion.js";

const DEFAULT_WORKSPACE_SLUG = "default-workspace";
const DEFAULT_WORKSPACE_NAME = "Default Workspace";

function mapLegacyFeatures(result) {
  const features = Array.isArray(result?.features) ? result.features : [];
  return features.map((feature, index) => ({
    featureId: `F-${String(index + 1).padStart(3, "0")}`,
    name: String(feature?.name || `Feature ${index + 1}`).slice(0, 200),
    description: "",
    status: "planned",
    notes: feature?.sourceQuote ? `Source quote: "${String(feature.sourceQuote).slice(0, 800)}"` : "",
  }));
}

async function resolveTargetWorkspace(WorkspaceModel, workspaceId) {
  if (workspaceId) {
    const found = await WorkspaceModel.findById(workspaceId).lean();
    if (found) return found;
  }

  let workspace = await WorkspaceModel.findOne({ slug: DEFAULT_WORKSPACE_SLUG }).lean();
  if (!workspace) {
    workspace = await WorkspaceModel.findOne().sort({ createdAt: 1 }).lean();
  }
  if (!workspace) {
    const created = await WorkspaceModel.create({
      name: DEFAULT_WORKSPACE_NAME,
      slug: DEFAULT_WORKSPACE_SLUG,
      plan: "standard",
    });
    workspace = created.toObject ? created.toObject() : created;
  }
  return workspace;
}

/**
 * Idempotently wraps legacy Analysis documents into Projects and v1 ProjectVersions.
 * Dependencies are injectable for unit testing without MongoDB.
 */
export async function migrateAnalyses({
  AnalysisModel = Analysis,
  WorkspaceModel = Workspace,
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  workspaceId = null,
  logger = console,
} = {}) {
  const analyses = await AnalysisModel.find().sort({ createdAt: 1 }).lean();
  const summary = {
    total: analyses.length,
    createdProjects: 0,
    createdVersions: 0,
    linkedAnalyses: 0,
    skipped: 0,
    workspaceId: null,
  };

  if (analyses.length === 0) {
    return summary;
  }

  const defaultWorkspace = await resolveTargetWorkspace(WorkspaceModel, workspaceId);
  summary.workspaceId = String(defaultWorkspace._id);

  for (const doc of analyses) {
    const targetWorkspaceId = doc.workspaceId || defaultWorkspace._id;
    let project = await ProjectModel.findOne({ legacyAnalysisId: doc._id });

    if (!project) {
      project = await ProjectModel.create({
        workspaceId: targetWorkspaceId,
        name: String(doc.title || "Migrated Analysis").slice(0, 200),
        clientName: "Legacy Import",
        status: "active",
        budget: {
          currency: "INR",
          flexibility: "unknown",
          paymentModel: "unknown",
          status: "not_provided",
        },
        existingFeatures: mapLegacyFeatures(doc.result),
        primaryObjective: Array.isArray(doc.result?.objectives)
          ? String(doc.result.objectives[0] || "").slice(0, 1000)
          : "",
        tags: ["legacy-import"],
        legacyAnalysisId: doc._id,
      });
      summary.createdProjects += 1;
    }

    let version = await ProjectVersionModel.findOne({ legacyAnalysisId: doc._id });
    if (!version) {
      const resultPayload =
        doc.result && typeof doc.result === "object"
          ? { ...doc.result, schemaVersion: 1 }
          : { schemaVersion: 1 };

      version = await ProjectVersionModel.create({
        projectId: project._id,
        workspaceId: targetWorkspaceId,
        versionNumber: 1,
        schemaVersion: 1,
        mode: "legacy_import",
        sourceText: doc.sourceText || "(legacy source unavailable)",
        result: resultPayload,
        changeSummary: "Migrated from legacy Analysis record",
        legacyAnalysisId: doc._id,
      });
      summary.createdVersions += 1;
    }

    let didUpdate = false;
    if (!project.currentVersionId || String(project.currentVersionId) !== String(version._id)) {
      await ProjectModel.updateOne(
        { _id: project._id },
        { $set: { currentVersionId: version._id } }
      );
      didUpdate = true;
    }

    if (!doc.workspaceId || !doc.projectId) {
      await AnalysisModel.updateOne(
        { _id: doc._id },
        { $set: { workspaceId: targetWorkspaceId, projectId: project._id } }
      );
      summary.linkedAnalyses += 1;
      didUpdate = true;
    }

    if (!didUpdate) {
      summary.skipped += 1;
    }
  }

  logger.info?.(
    `Migration complete: total=${summary.total}, createdProjects=${summary.createdProjects}, createdVersions=${summary.createdVersions}, skipped=${summary.skipped}`
  );
  return summary;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  await import("dotenv/config");
  const { connectDB } = await import("../src/config/db.js");
  const mongoose = (await import("mongoose")).default;

  await connectDB();
  try {
    const result = await migrateAnalyses();
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}
