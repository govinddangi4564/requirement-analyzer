import mongoose from "mongoose";

export const PROJECT_STATUSES = ["draft", "active", "in_review", "approved", "archived"];
export const CURRENCIES = ["INR", "USD", "EUR", "GBP"];
export const BUDGET_FLEXIBILITIES = ["fixed", "flexible", "unknown"];
export const PAYMENT_MODELS = ["fixed_price", "time_and_material", "unknown"];
export const BUDGET_STATUSES = ["provided", "not_provided"];
export const EXISTING_FEATURE_STATUSES = ["planned", "in_progress", "delivered"];

const budgetSchema = new mongoose.Schema(
  {
    amount: { type: Number, min: 0, default: null },
    min: { type: Number, min: 0, default: null },
    max: {
      type: Number,
      min: 0,
      default: null,
      validate: {
        validator(value) {
          if (value == null || this.min == null) return true;
          return value >= this.min;
        },
        message: "budget.max must be greater than or equal to budget.min",
      },
    },
    currency: { type: String, enum: CURRENCIES, default: "INR" },
    flexibility: { type: String, enum: BUDGET_FLEXIBILITIES, default: "unknown" },
    paymentModel: { type: String, enum: PAYMENT_MODELS, default: "unknown" },
    status: { type: String, enum: BUDGET_STATUSES, default: "not_provided" },
  },
  { _id: false }
);

const existingFeatureSchema = new mongoose.Schema(
  {
    featureId: { type: String, required: true, trim: true, maxlength: 60 },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, default: "", maxlength: 2000 },
    status: {
      type: String,
      enum: EXISTING_FEATURE_STATUSES,
      default: "planned",
    },
    notes: { type: String, default: "", maxlength: 1000 },
  },
  { _id: false }
);

const projectSchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 200 },
    clientName: { type: String, trim: true, maxlength: 200, default: "" },
    clientEmail: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 200,
      default: "",
      validate: {
        validator(value) {
          if (!value) return true;
          return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
        },
        message: "Invalid clientEmail address",
      },
    },
    status: {
      type: String,
      enum: PROJECT_STATUSES,
      default: "active",
    },
    budget: { type: budgetSchema, default: () => ({}) },
    targetDeadline: { type: Date, default: null },
    currentVersionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProjectVersion",
      default: null,
    },
    existingFeatures: { type: [existingFeatureSchema], default: [] },
    tags: { type: [{ type: String, trim: true, maxlength: 50 }], default: [] },
    primaryObjective: { type: String, default: "", maxlength: 1000 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    assignedUserIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      default: [],
    },
    legacyAnalysisId: { type: mongoose.Schema.Types.ObjectId, ref: "Analysis" },
    archivedAt: { type: Date, default: null },
    baselineVersionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProjectVersion",
      default: null,
    },
    baselineVersionNumber: { type: Number, default: null },
    approvalStatus: {
      type: String,
      enum: ["draft", "submitted", "approved", "changes_requested"],
      default: "draft",
    },
  },
  { timestamps: true }
);

projectSchema.index({ workspaceId: 1, updatedAt: -1 });
projectSchema.index({ workspaceId: 1, status: 1, updatedAt: -1 });
projectSchema.index({ name: "text", clientName: "text", tags: "text" });
projectSchema.index(
  { legacyAnalysisId: 1 },
  { unique: true, partialFilterExpression: { legacyAnalysisId: { $type: "objectId" } } }
);

export const Project = mongoose.models.Project || mongoose.model("Project", projectSchema);
