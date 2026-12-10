import mongoose from "mongoose";

export const DOCUMENT_TYPES = ["proposal", "sow", "srs"];

const documentSectionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 80 },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    body: { type: String, default: "", maxlength: 30000 },
    requiresLegalReview: { type: Boolean, default: false },
    dataBacked: { type: Boolean, default: false },
  },
  { _id: false }
);

const projectDocumentSchema = new mongoose.Schema(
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
    docType: {
      type: String,
      required: true,
      enum: DOCUMENT_TYPES,
    },
    docVersion: { type: Number, required: true, min: 1 },
    title: { type: String, required: true, trim: true, maxlength: 240 },
    sections: { type: [documentSectionSchema], default: [] },
    brandingSnapshot: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    pricingSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
    source: {
      type: String,
      enum: ["ai_suggested", "manual_edit"],
      default: "ai_suggested",
    },
    parentDocId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProjectDocument",
      default: null,
    },
    tokenUsage: {
      promptTokens: { type: Number, default: 0, min: 0 },
      outputTokens: { type: Number, default: 0, min: 0 },
      totalTokens: { type: Number, default: 0, min: 0 },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

projectDocumentSchema.index(
  { workspaceId: 1, projectId: 1, versionId: 1, docType: 1, docVersion: -1 },
  { unique: true }
);

export const ProjectDocument =
  mongoose.models.ProjectDocument || mongoose.model("ProjectDocument", projectDocumentSchema);
