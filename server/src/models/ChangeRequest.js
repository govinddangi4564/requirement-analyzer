import mongoose from "mongoose";
import { CURRENCIES } from "./Project.js";

const changeRequestSchema = new mongoose.Schema(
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
    baselineVersionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProjectVersion",
      required: true,
    },
    baselineVersionNumber: { type: Number, required: true, min: 1 },
    targetVersionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProjectVersion",
      required: true,
    },
    targetVersionNumber: { type: Number, required: true, min: 1 },
    title: { type: String, required: true, trim: true, maxlength: 240 },
    description: { type: String, trim: true, maxlength: 4000, default: "" },
    scopeDeltaSummary: {
      addedFeaturesCount: { type: Number, default: 0 },
      removedFeaturesCount: { type: Number, default: 0 },
      modifiedFeaturesCount: { type: Number, default: 0 },
    },
    timeImpactDays: { type: Number, default: 0 },
    costImpactMinor: { type: Number, default: 0 },
    currency: { type: String, enum: CURRENCIES, default: "INR" },
    status: {
      type: String,
      enum: ["proposed", "approved", "rejected"],
      default: "proposed",
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    decidedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

changeRequestSchema.index({ workspaceId: 1, projectId: 1, createdAt: -1 });

export const ChangeRequest =
  mongoose.models.ChangeRequest || mongoose.model("ChangeRequest", changeRequestSchema);
