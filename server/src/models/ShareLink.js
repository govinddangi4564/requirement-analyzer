import mongoose from "mongoose";

const shareLinkSchema = new mongoose.Schema(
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
    versionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProjectVersion",
      default: null,
    },
    tokenHash: { type: String, required: true, unique: true },
    tokenPrefix: { type: String, default: "", maxlength: 16 },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    expiresAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    passwordHash: { type: String, default: null },
    includeInternal: { type: Boolean, default: false },
    includeRisks: { type: Boolean, default: false },
    includeBudget: { type: Boolean, default: false },
    allowClarificationAnswers: { type: Boolean, default: true },
    allowApproval: { type: Boolean, default: true },
    lastAccessedAt: { type: Date, default: null },
    accessCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

shareLinkSchema.index({ projectId: 1, createdAt: -1 });

export const ShareLink =
  mongoose.models.ShareLink || mongoose.model("ShareLink", shareLinkSchema);
