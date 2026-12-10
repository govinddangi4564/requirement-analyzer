import mongoose from "mongoose";

export const PROJECT_TYPES = [
  "web_app",
  "mobile_app",
  "ecommerce",
  "saas",
  "internal_tool",
  "ai_ml",
];

const projectQualitySchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    versionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProjectVersion",
      required: true,
    },
    projectType: {
      type: String,
      enum: PROJECT_TYPES,
      default: "web_app",
    },
    ambiguityFindings: { type: [mongoose.Schema.Types.Mixed], default: [] },
    conflictFindings: { type: [mongoose.Schema.Types.Mixed], default: [] },
    completeness: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    traceabilityMatrix: { type: [mongoose.Schema.Types.Mixed], default: [] },
    testCases: { type: [mongoose.Schema.Types.Mixed], default: [] },
    tokenUsage: {
      promptTokens: { type: Number, default: 0, min: 0 },
      outputTokens: { type: Number, default: 0, min: 0 },
      totalTokens: { type: Number, default: 0, min: 0 },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

projectQualitySchema.index({ workspaceId: 1, projectId: 1, versionId: 1 }, { unique: true });

const qualityFindingDecisionSchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    findingKey: { type: String, required: true, trim: true, maxlength: 200 },
    status: {
      type: String,
      enum: ["open", "resolved", "ignored"],
      default: "open",
    },
    reason: { type: String, trim: true, maxlength: 1000, default: "" },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

qualityFindingDecisionSchema.index(
  { workspaceId: 1, projectId: 1, findingKey: 1 },
  { unique: true }
);

export const ProjectQuality =
  mongoose.models.ProjectQuality || mongoose.model("ProjectQuality", projectQualitySchema);

export const QualityFindingDecision =
  mongoose.models.QualityFindingDecision ||
  mongoose.model("QualityFindingDecision", qualityFindingDecisionSchema);
