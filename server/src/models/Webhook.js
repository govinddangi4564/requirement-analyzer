import mongoose from "mongoose";

export const WEBHOOK_EVENTS = [
  "analysis.finished",
  "clarification.answered",
  "approval.approved",
  "approval.changes_requested",
  "share.opened",
  "quota.near_limit",
];

const webhookEndpointSchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    url: { type: String, required: true, trim: true, maxlength: 500 },
    description: { type: String, trim: true, maxlength: 200, default: "" },
    events: {
      type: [{ type: String, enum: WEBHOOK_EVENTS }],
      default: ["approval.approved", "clarification.answered"],
    },
    secret: { type: String, required: true },
    secretPrefix: { type: String, required: true, maxlength: 16 },
    isActive: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

webhookEndpointSchema.index({ workspaceId: 1, isActive: 1 });

const webhookDeliverySchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    webhookId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "WebhookEndpoint",
      required: true,
      index: true,
    },
    event: { type: String, required: true, maxlength: 80 },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ["pending", "retrying", "delivered", "failed"],
      default: "pending",
    },
    attempts: { type: Number, default: 0, min: 0 },
    maxAttempts: { type: Number, default: 4 },
    nextRetryAt: { type: Date, default: null },
    lastStatusCode: { type: Number, default: null },
    lastError: { type: String, default: "", maxlength: 1000 },
    deliveredAt: { type: Date, default: null },
  },
  { timestamps: true }
);

webhookDeliverySchema.index({ workspaceId: 1, createdAt: -1 });
webhookDeliverySchema.index({ status: 1, nextRetryAt: 1 });

export const WebhookEndpoint =
  mongoose.models.WebhookEndpoint || mongoose.model("WebhookEndpoint", webhookEndpointSchema);

export const WebhookDelivery =
  mongoose.models.WebhookDelivery || mongoose.model("WebhookDelivery", webhookDeliverySchema);
