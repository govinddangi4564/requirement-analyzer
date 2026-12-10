import mongoose from "mongoose";

const projectDesignSchema = new mongoose.Schema(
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
    source: {
      type: String,
      enum: ["ai_suggested"],
      default: "ai_suggested",
    },
    architecture: {
      nodes: { type: [mongoose.Schema.Types.Mixed], default: [] },
      edges: { type: [mongoose.Schema.Types.Mixed], default: [] },
    },
    entities: { type: [mongoose.Schema.Types.Mixed], default: [] },
    sequences: { type: [mongoose.Schema.Types.Mixed], default: [] },
    endpoints: { type: [mongoose.Schema.Types.Mixed], default: [] },
    mermaid: {
      architecture: { type: String, default: "" },
      er: { type: String, default: "" },
      sequence: { type: String, default: "" },
    },
    tokenUsage: {
      promptTokens: { type: Number, default: 0, min: 0 },
      outputTokens: { type: Number, default: 0, min: 0 },
      totalTokens: { type: Number, default: 0, min: 0 },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

projectDesignSchema.index({ workspaceId: 1, projectId: 1, versionId: 1 }, { unique: true });

export const ProjectDesign =
  mongoose.models.ProjectDesign || mongoose.model("ProjectDesign", projectDesignSchema);
