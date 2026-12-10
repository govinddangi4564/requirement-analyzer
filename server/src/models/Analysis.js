import mongoose from "mongoose";

const analysisSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, maxlength: 200 },
    sourceText: { type: String, required: true },
    result: { type: mongoose.Schema.Types.Mixed, required: true },
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      default: null,
      index: true,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Project",
      default: null,
    },
  },
  { timestamps: true }
);

export const Analysis = mongoose.models.Analysis || mongoose.model("Analysis", analysisSchema);
