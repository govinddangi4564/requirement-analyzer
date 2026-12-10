import mongoose from "mongoose";

export const USER_ROLES = ["admin", "manager", "analyst", "viewer"];

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 120 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
      maxlength: 200,
    },
    passwordHash: { type: String, required: true },
    role: {
      type: String,
      required: true,
      enum: USER_ROLES,
      default: "analyst",
    },
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    assignedProjectIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Project" }],
      default: [],
    },
    isActive: { type: Boolean, default: true },
    dailyAnalysisQuota: { type: Number, default: null, min: 1 },
    lastLoginAt: { type: Date, default: null },
    notificationPreferences: {
      emailOnClarification: { type: Boolean, default: true },
      emailOnApproval: { type: Boolean, default: true },
      emailOnAnalysis: { type: Boolean, default: true },
      emailOnQuota: { type: Boolean, default: true },
      unsubscribedNonCritical: { type: Boolean, default: false },
    },
  },
  { timestamps: true }
);

userSchema.index({ workspaceId: 1, role: 1 });

export const User = mongoose.models.User || mongoose.model("User", userSchema);
