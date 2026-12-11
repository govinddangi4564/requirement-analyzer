import mongoose from "mongoose";

export const VERSION_MODES = [
  "new_project",
  "change_request",
  "manual_edit",
  "reanalysis",
  "legacy_import",
];

const sourceFileSchema = new mongoose.Schema(
  {
    filename: { type: String, required: true, maxlength: 255 },
    mimeType: { type: String, default: "", maxlength: 120 },
    sizeBytes: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const sectionCommentSchema = new mongoose.Schema(
  {
    commentId: { type: String, required: true, maxlength: 60 },
    section: { type: String, required: true, trim: true, maxlength: 60 },
    body: { type: String, required: true, trim: true, minlength: 1, maxlength: 2000 },
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    authorName: { type: String, required: true, maxlength: 120 },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const projectVersionSchema = new mongoose.Schema(
  {
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    versionNumber: { type: Number, required: true, min: 1 },
    schemaVersion: { type: Number, required: true, enum: [1, 2], default: 2 },
    mode: {
      type: String,
      required: true,
      enum: VERSION_MODES,
      default: "new_project",
    },
    sourceText: { type: String, required: true },
    sourceFiles: { type: [sourceFileSchema], default: [] },
    result: { type: mongoose.Schema.Types.Mixed, required: true },
    changeSummary: { type: String, default: "", maxlength: 1000 },
    parentVersionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProjectVersion",
      default: null,
    },
    comments: { type: [sectionCommentSchema], default: [] },
    tokenUsage: {
      promptTokens: { type: Number, default: 0, min: 0 },
      outputTokens: { type: Number, default: 0, min: 0 },
      totalTokens: { type: Number, default: 0, min: 0 },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    editedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    legacyAnalysisId: { type: mongoose.Schema.Types.ObjectId, ref: "Analysis" },
  },
  { timestamps: true }
);

projectVersionSchema.index({ projectId: 1, versionNumber: -1 }, { unique: true });
projectVersionSchema.index({ workspaceId: 1, createdAt: -1 });
projectVersionSchema.index(
  { legacyAnalysisId: 1 },
  { unique: true, partialFilterExpression: { legacyAnalysisId: { $type: "objectId" } } }
);

export const ProjectVersion =
  mongoose.models.ProjectVersion || mongoose.model("ProjectVersion", projectVersionSchema);
