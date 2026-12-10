import mongoose from "mongoose";

const apiKeySchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 120 },
    keyPrefix: { type: String, required: true, trim: true, maxlength: 24 },
    keyHash: { type: String, required: true, unique: true },
    scopes: {
      type: [{ type: String, enum: ["read", "write"] }],
      default: ["read"],
    },
    role: {
      type: String,
      enum: ["admin", "manager", "analyst", "viewer"],
      default: "analyst",
    },
    lastUsedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

apiKeySchema.index({ workspaceId: 1, createdAt: -1 });

export const ApiKey =
  mongoose.models.ApiKey || mongoose.model("ApiKey", apiKeySchema);
