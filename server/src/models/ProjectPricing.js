import mongoose from "mongoose";
import { CURRENCIES } from "./Project.js";

const projectPricingSchema = new mongoose.Schema(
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
    currency: { type: String, enum: CURRENCIES, default: "INR" },
    contingencyPercent: { type: Number, min: 0, max: 100, default: 15 },
    taxPercent: { type: Number, min: 0, max: 100, default: 0 },
    discountPercent: { type: Number, min: 0, max: 100, default: 0 },
    activeScenario: {
      type: String,
      enum: ["lean_mvp", "standard", "premium"],
      default: "standard",
    },
    rateCardSnapshot: { type: [mongoose.Schema.Types.Mixed], default: [] },
    scenarios: { type: [mongoose.Schema.Types.Mixed], default: [] },
    costByPhase: { type: [mongoose.Schema.Types.Mixed], default: [] },
    costByRole: { type: [mongoose.Schema.Types.Mixed], default: [] },
    paymentSchedule: { type: [mongoose.Schema.Types.Mixed], default: [] },
    budgetComparison: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    labelNotice: {
      type: String,
      default: "Estimate only — calculated from milestone effort and workspace rate cards, not a formal commercial quote.",
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

projectPricingSchema.index({ workspaceId: 1, projectId: 1, versionId: 1 }, { unique: true });

export const ProjectPricing =
  mongoose.models.ProjectPricing || mongoose.model("ProjectPricing", projectPricingSchema);
