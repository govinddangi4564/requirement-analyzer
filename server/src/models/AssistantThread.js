import mongoose from "mongoose";

const assistantMessageSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, maxlength: 80 },
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, required: true, maxlength: 15000 },
    versionId: { type: mongoose.Schema.Types.ObjectId, ref: "ProjectVersion", default: null },
    citations: { type: [mongoose.Schema.Types.Mixed], default: [] },
    notFoundInBrief: { type: Boolean, default: false },
    suggestedClarification: { type: String, default: "", maxlength: 1000 },
    clarificationAdded: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const assistantThreadSchema = new mongoose.Schema(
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
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    messages: { type: [assistantMessageSchema], default: [] },
  },
  { timestamps: true }
);

assistantThreadSchema.index(
  { workspaceId: 1, projectId: 1, userId: 1 },
  { unique: true }
);

export const AssistantThread =
  mongoose.models.AssistantThread || mongoose.model("AssistantThread", assistantThreadSchema);
