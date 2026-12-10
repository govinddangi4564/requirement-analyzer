import mongoose from "mongoose";

const approvalRecordSchema = new mongoose.Schema(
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
    versionNumber: { type: Number, required: true, min: 1 },
    shareLinkId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ShareLink",
      default: null,
    },
    status: {
      type: String,
      required: true,
      enum: ["submitted", "approved", "changes_requested"],
    },
    reviewerName: { type: String, required: true, trim: true, maxlength: 140 },
    reviewerEmail: { type: String, trim: true, lowercase: true, maxlength: 200, default: "" },
    notes: { type: String, trim: true, maxlength: 4000, default: "" },
    ipHash: { type: String, default: "", maxlength: 128 },
    baselineLocked: { type: Boolean, default: false },
    isImmutable: { type: Boolean, default: true, immutable: true },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

approvalRecordSchema.index({ workspaceId: 1, projectId: 1, createdAt: -1 });

// Approval records are append-only immutable ledger entries.
function blockMutation(next) {
  next(new Error("Approval records are immutable and cannot be modified."));
}
approvalRecordSchema.pre("updateOne", blockMutation);
approvalRecordSchema.pre("updateMany", blockMutation);
approvalRecordSchema.pre("findOneAndUpdate", blockMutation);

export const ApprovalRecord =
  mongoose.models.ApprovalRecord || mongoose.model("ApprovalRecord", approvalRecordSchema);
