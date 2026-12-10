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
      defaultContingencyPercent: { type: Number, min: 0, max: 100, default: 15 },
      preferredStack: { type: [String], default: [] },
      outputLanguage: { type: String, enum: ["English", "Hindi"], default: "English" },
      terminologyLabel: { type: String, enum: ["phase", "sprint"], default: "phase" },
      branding: {
        companyName: { type: String, trim: true, maxlength: 140, default: "" },
        primaryColor: { type: String, trim: true, maxlength: 20, default: "#173b67" },
        footerText: { type: String, trim: true, maxlength: 300, default: "" },
        logoStorageKey: { type: String, default: "" },
        logoMimeType: { type: String, default: "" },
      },
    },
  },
  { timestamps: true }
);

export const Workspace =
  mongoose.models.Workspace || mongoose.model("Workspace", workspaceSchema);
