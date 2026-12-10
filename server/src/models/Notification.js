import mongoose from "mongoose";

const notificationSchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Project",
      default: null,
    },
    type: {
      type: String,
      required: true,
      enum: [
        "clarification.answered",
        "approval.approved",
        "approval.changes_requested",
        "approval.submitted",
        "share.opened",
        "quota.near_limit",
        "analysis.finished",
      ],
    },
    title: { type: String, required: true, trim: true, maxlength: 240 },
    message: { type: String, default: "", maxlength: 1000 },
    linkPath: { type: String, default: "", maxlength: 300 },
    readByUserIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      default: [],
    },
  },
  { timestamps: true }
);

notificationSchema.index({ workspaceId: 1, createdAt: -1 });

export const Notification =
  mongoose.models.Notification || mongoose.model("Notification", notificationSchema);
