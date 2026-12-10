import mongoose from "mongoose";

const acceptanceCriterionSchema = new mongoose.Schema(
  {
    given: { type: String, required: true, trim: true, maxlength: 1000 },
    when: { type: String, required: true, trim: true, maxlength: 1000 },
    then: { type: String, required: true, trim: true, maxlength: 1000 },
  },
  { _id: false }
);

const backlogTaskSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true, maxlength: 60 },
    title: { type: String, required: true, trim: true, maxlength: 250 },
    description: { type: String, default: "", maxlength: 1500 },
    estimateHours: { type: Number, min: 0, default: 2 },
    ownerRole: { type: String, trim: true, maxlength: 80, default: "Engineer" },
    status: {
      type: String,
      enum: ["todo", "in_progress", "done"],
      default: "todo",
    },
  },
  { _id: false }
);

const userStorySchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true, maxlength: 60 },
    title: { type: String, required: true, trim: true, maxlength: 250 },
    asA: { type: String, required: true, trim: true, maxlength: 200 },
    iWant: { type: String, required: true, trim: true, maxlength: 500 },
    soThat: { type: String, required: true, trim: true, maxlength: 500 },
    acceptanceCriteria: { type: [acceptanceCriterionSchema], default: [] },
    storyPoints: { type: Number, min: 0, max: 100, default: 3 },
    priority: {
      type: String,
      enum: ["Must", "Should", "Could", "Won't"],
      default: "Must",
    },
    linkedFeatureId: { type: String, default: null, maxlength: 60 },
    linkedPhaseOrder: { type: Number, min: 0, default: 1 },
    linkedPhaseName: { type: String, trim: true, maxlength: 150, default: "Unassigned" },
    dependencies: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    tasks: { type: [backlogTaskSchema], default: [] },
    status: {
      type: String,
      enum: ["todo", "in_progress", "done"],
      default: "todo",
    },
    position: { type: Number, min: 0, default: 0 },
  },
  { _id: false }
);

const epicSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true, maxlength: 60 },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, default: "", maxlength: 2000 },
    priority: {
      type: String,
      enum: ["Must", "Should", "Could", "Won't"],
      default: "Must",
    },
    linkedFeatureIds: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    linkedPhaseOrder: { type: Number, min: 0, default: 1 },
    stories: { type: [userStorySchema], default: [] },
  },
  { _id: false }
);

const projectBacklogSchema = new mongoose.Schema(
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
    epics: { type: [epicSchema], default: [] },
    totals: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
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

projectBacklogSchema.index({ workspaceId: 1, projectId: 1, versionId: 1 }, { unique: true });

export const ProjectBacklog =
  mongoose.models.ProjectBacklog || mongoose.model("ProjectBacklog", projectBacklogSchema);
