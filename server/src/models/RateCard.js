import mongoose from "mongoose";
import { CURRENCIES } from "./Project.js";

const rateCardSchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    role: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    billingUnit: {
      type: String,
      enum: ["daily", "hourly"],
      default: "daily",
    },
    hoursPerDay: { type: Number, min: 1, max: 24, default: 8 },
    rateMinor: { type: Number, required: true, min: 0 },
    currency: { type: String, enum: CURRENCIES, default: "INR" },
    isDefault: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

rateCardSchema.index({ workspaceId: 1, role: 1 });

export const RateCard =
  mongoose.models.RateCard || mongoose.model("RateCard", rateCardSchema);
