import mongoose from "mongoose";

const workspaceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 120 },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: /^[a-z0-9-]+$/,
      maxlength: 80,
    },
    plan: {
      type: String,
      enum: ["standard", "pro", "enterprise"],
      default: "standard",
    },
    dailyAnalysisQuota: { type: Number, default: 100, min: 1 },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    settings: {
      defaultCurrency: {
        type: String,
        enum: ["INR", "USD", "EUR", "GBP"],
        default: "INR",
      },
    },
  },
  { timestamps: true }
);

export const Workspace =
  mongoose.models.Workspace || mongoose.model("Workspace", workspaceSchema);
