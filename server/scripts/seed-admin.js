import { pathToFileURL } from "node:url";
import { User } from "../src/models/User.js";
import { Workspace } from "../src/models/Workspace.js";
import { AuditLog } from "../src/models/AuditLog.js";
import { hashPassword, PasswordSchema, slugifyWorkspace } from "../src/services/auth.js";

/**
 * Idempotently creates the initial admin user and workspace from environment variables.
 */
export async function seedAdmin({
  UserModel = User,
  WorkspaceModel = Workspace,
  AuditLogModel = AuditLog,
  email = process.env.SEED_ADMIN_EMAIL,
  password = process.env.SEED_ADMIN_PASSWORD,
  name = process.env.SEED_ADMIN_NAME || "Workspace Admin",
  workspaceName = process.env.SEED_WORKSPACE_NAME || "Default Workspace",
  logger = console,
} = {}) {
  if (!email || !password) {
    throw new Error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must be set.");
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const pwCheck = PasswordSchema.safeParse(password);
  if (!pwCheck.success) {
    throw new Error(`Invalid SEED_ADMIN_PASSWORD: ${pwCheck.error.issues[0]?.message}`);
  }

  const existingUser = await UserModel.findOne({ email: normalizedEmail }).lean();
  if (existingUser) {
    logger.info?.(`Admin user ${normalizedEmail} already exists; skipping seed.`);
    return { created: false, userId: String(existingUser._id), workspaceId: String(existingUser.workspaceId) };
  }

  let workspace = await WorkspaceModel.findOne({ slug: "default-workspace" }).lean();
  if (!workspace) {
    const createdWs = await WorkspaceModel.create({
      name: workspaceName,
      slug: workspaceName === "Default Workspace" ? "default-workspace" : slugifyWorkspace(workspaceName),
      plan: "enterprise",
    });
    workspace = createdWs.toObject ? createdWs.toObject() : createdWs;
  }

  const passwordHash = await hashPassword(password);
  const createdUser = await UserModel.create({
    name,
    email: normalizedEmail,
    passwordHash,
    role: "admin",
    workspaceId: workspace._id,
  });

  if (!workspace.ownerId) {
    await WorkspaceModel.updateOne(
      { _id: workspace._id },
      { $set: { ownerId: createdUser._id } }
    );
  }

  await AuditLogModel.create({
    workspaceId: workspace._id,
    userId: createdUser._id,
    action: "auth.seed_admin",
    resourceType: "user",
    resourceId: String(createdUser._id),
    metadata: { email: normalizedEmail },
  });

  logger.info?.(`Seeded admin user ${normalizedEmail} in workspace ${workspace.name}.`);
  return {
    created: true,
    userId: String(createdUser._id),
    workspaceId: String(workspace._id),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  await import("dotenv/config");
  const { connectDB } = await import("../src/config/db.js");
  const mongoose = (await import("mongoose")).default;

  await connectDB();
  try {
    const result = await seedAdmin();
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}
