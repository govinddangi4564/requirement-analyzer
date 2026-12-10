import mongoose from "mongoose";

export const BUILT_IN_TEMPLATE_KEYS = [
  "web_app",
  "mobile_app",
  "ecommerce",
  "saas",
  "internal_tool",
  "erp_crm",
  "ai_ml",
];

const analysisTemplateSchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 140 },
    projectType: {
      type: String,
      enum: BUILT_IN_TEMPLATE_KEYS,
      default: "web_app",
    },
    description: { type: String, trim: true, maxlength: 600, default: "" },
    checklistAreas: { type: [String], default: [] },
    defaultPhases: { type: [String], default: [] },
    defaultStackHints: { type: [String], default: [] },
    questionBank: { type: [String], default: [] },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

analysisTemplateSchema.index({ workspaceId: 1, name: 1 });

export const AnalysisTemplate =
  mongoose.models.AnalysisTemplate ||
  mongoose.model("AnalysisTemplate", analysisTemplateSchema);
