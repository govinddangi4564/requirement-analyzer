import mongoose from "mongoose";

export const ASSET_TYPES = [
  "design",
  "logo",
  "brand_guide",
  "wireframe",
  "figma_link",
  "photo",
  "video",
  "document",
  "existing_site",
  "other",
];
export const ASSET_KINDS = ["file", "link"];
export const ASSET_STATUSES = ["requested", "received", "not_applicable"];
export const STORAGE_PROVIDERS = ["memory", "s3", "cloudinary", "external_link"];

const assetSchema = new mongoose.Schema(
  {
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    requestKey: { type: String, default: "", maxlength: 120 },
    type: { type: String, enum: ASSET_TYPES, default: "other" },
    kind: { type: String, enum: ASSET_KINDS, required: true },
    originalName: { type: String, required: true, trim: true, minlength: 1, maxlength: 255 },
    sanitizedName: { type: String, default: "", maxlength: 255 },
    mimeType: { type: String, default: "", maxlength: 150 },
    sizeBytes: { type: Number, default: 0, min: 0 },
    storageKey: { type: String, default: "", maxlength: 500 },
    storageProvider: {
      type: String,
      enum: STORAGE_PROVIDERS,
      default: "memory",
    },
    url: {
      type: String,
      default: "",
      maxlength: 2048,
      validate: {
        validator(value) {
          if (!value) return true;
          try {
            const parsed = new URL(value);
            return parsed.protocol === "http:" || parsed.protocol === "https:";
          } catch {
            return false;
          }
        },
        message: "Asset URL must be a valid http or https URL",
      },
    },
    status: { type: String, enum: ASSET_STATUSES, default: "received" },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

assetSchema.index({ projectId: 1, createdAt: -1 });
assetSchema.index({ workspaceId: 1, createdAt: -1 });

export const Asset = mongoose.models.Asset || mongoose.model("Asset", assetSchema);
