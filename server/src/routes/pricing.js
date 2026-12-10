import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { CURRENCIES, Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { RateCard } from "../models/RateCard.js";
import { ProjectPricing } from "../models/ProjectPricing.js";
import { AuditLog } from "../models/AuditLog.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { requireFeature } from "../config/featureFlags.js";
import { recordAudit } from "../services/audit.js";
import {
  calculateProjectPricing,
  toMinorUnits,
  validatePaymentSchedulePercentages,
} from "../services/pricing.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const RateCardCreateSchema = z.object({
  role: z.string().trim().min(1, "Role name is required.").max(100),
  billingUnit: z.enum(["daily", "hourly"]).default("daily"),
  hoursPerDay: z.number().min(1).max(24).optional().default(8),
  rate: z.number().nonnegative("Rate must be non-negative."),
  currency: z.enum(CURRENCIES).default("INR"),
  isDefault: z.boolean().optional().default(false),
});

const RateCardUpdateSchema = z
  .object({
    role: z.string().trim().min(1).max(100).optional(),
    billingUnit: z.enum(["daily", "hourly"]).optional(),
    hoursPerDay: z.number().min(1).max(24).optional(),
    rate: z.number().nonnegative().optional(),
    currency: z.enum(CURRENCIES).optional(),
    isDefault: z.boolean().optional(),
  })
  .refine((o) => Object.keys(o).length > 0, "At least one field is required.");

const PaymentItemSchema = z.object({
  order: z.number().int().min(0).optional(),
  name: z.string().trim().min(1).max(180),
  percentage: z.number().min(0).max(100),
});

const CalculatePricingSchema = z.object({
  currency: z.enum(CURRENCIES).optional(),
  contingencyPercent: z.number().min(0).max(100).optional().default(15),
  taxPercent: z.number().min(0).max(100).optional().default(0),
  discountPercent: z.number().min(0).max(100).optional().default(0),
  activeScenario: z.enum(["lean_mvp", "standard", "premium"]).optional().default("standard"),
  paymentSchedule: z.array(PaymentItemSchema).optional(),
});

const UpdatePricingSchema = z
  .object({
    currency: z.enum(CURRENCIES).optional(),
    contingencyPercent: z.number().min(0).max(100).optional(),
    taxPercent: z.number().min(0).max(100).optional(),
    discountPercent: z.number().min(0).max(100).optional(),
    activeScenario: z.enum(["lean_mvp", "standard", "premium"]).optional(),
    paymentSchedule: z.array(PaymentItemSchema).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, "At least one field must be provided.");

function summarizeRateCard(doc) {
  return {
    id: String(doc._id),
    workspaceId: String(doc.workspaceId),
    role: doc.role,
    billingUnit: doc.billingUnit,
    hoursPerDay: doc.hoursPerDay ?? 8,
    rateMinor: doc.rateMinor,
    rateMajor: Math.round(Number(doc.rateMinor || 0)) / 100,
    currency: doc.currency,
    isDefault: Boolean(doc.isDefault),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function summarizePricing(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    workspaceId: String(doc.workspaceId),
    projectId: String(doc.projectId),
    versionId: String(doc.versionId),
    currency: doc.currency,
    contingencyPercent: doc.contingencyPercent,
    taxPercent: doc.taxPercent,
    discountPercent: doc.discountPercent,
    activeScenario: doc.activeScenario,
    rateCardSnapshot: doc.rateCardSnapshot || [],
    scenarios: doc.scenarios || [],
    costByPhase: doc.costByPhase || [],
    costByRole: doc.costByRole || [],
    paymentSchedule: doc.paymentSchedule || [],
    budgetComparison: doc.budgetComparison || {},
    labelNotice: doc.labelNotice || "Estimate only — not a formal commercial quote.",
    updatedAt: doc.updatedAt,
  };
}

export function createRateCardsRouter({
  RateCardModel = RateCard,
  AuditLogModel = AuditLog,
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_PRICING", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  router.get("/", async (req, res, next) => {
    try {
      const items = await RateCardModel.find({ workspaceId: req.workspaceId })
        .sort({ isDefault: -1, role: 1 })
        .lean();
      return res.json(items.map(summarizeRateCard));
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/",
    requireRole("admin", "manager"),
    validateBody(RateCardCreateSchema),
    async (req, res, next) => {
      try {
        const body = req.body;
        if (body.isDefault) {
          await RateCardModel.updateMany(
            { workspaceId: req.workspaceId, isDefault: true },
            { $set: { isDefault: false } }
          );
        }
        const created = await RateCardModel.create({
          workspaceId: req.workspaceId,
          role: body.role,
          billingUnit: body.billingUnit,
          hoursPerDay: body.hoursPerDay,
          rateMinor: toMinorUnits(body.rate),
          currency: body.currency,
          isDefault: Boolean(body.isDefault),
          createdBy: req.auth.userId,
          updatedBy: req.auth.userId,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "rate_card.create",
          resourceType: "rate_card",
          resourceId: created._id,
          req,
          metadata: { role: created.role, currency: created.currency },
        });

        return res.status(201).json(summarizeRateCard(created));
      } catch (error) {
        return next(error);
      }
    }
  );

  router.patch(
    "/:rateId",
    requireRole("admin", "manager"),
    validateBody(RateCardUpdateSchema),
    async (req, res, next) => {
      try {
        if (!mongoose.isValidObjectId(req.params.rateId)) {
          return next(httpError(404, "Rate card not found."));
        }
        const updates = {};
        if (req.body.role !== undefined) updates.role = req.body.role;
        if (req.body.billingUnit !== undefined) updates.billingUnit = req.body.billingUnit;
        if (req.body.hoursPerDay !== undefined) updates.hoursPerDay = req.body.hoursPerDay;
        if (req.body.rate !== undefined) updates.rateMinor = toMinorUnits(req.body.rate);
        if (req.body.currency !== undefined) updates.currency = req.body.currency;
        if (req.body.isDefault !== undefined) updates.isDefault = req.body.isDefault;
        updates.updatedBy = req.auth.userId;

        if (updates.isDefault) {
          await RateCardModel.updateMany(
            { workspaceId: req.workspaceId, isDefault: true },
            { $set: { isDefault: false } }
          );
        }

        const updated = await RateCardModel.findOneAndUpdate(
          { _id: req.params.rateId, workspaceId: req.workspaceId },
          { $set: updates },
          { new: true }
        );
        if (!updated) {
          return next(httpError(404, "Rate card not found."));
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "rate_card.update",
          resourceType: "rate_card",
          resourceId: updated._id,
          req,
        });

        return res.json(summarizeRateCard(updated));
      } catch (error) {
        return next(error);
      }
    }
  );

  router.delete("/:rateId", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.rateId)) {
        return next(httpError(404, "Rate card not found."));
      }
      const deleted = await RateCardModel.findOneAndDelete({
        _id: req.params.rateId,
        workspaceId: req.workspaceId,
      });
      if (!deleted) {
        return next(httpError(404, "Rate card not found."));
      }
      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        action: "rate_card.delete",
        resourceType: "rate_card",
        resourceId: req.params.rateId,
        req,
      });
      return res.status(204).end();
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

export function createProjectPricingRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  RateCardModel = RateCard,
  ProjectPricingModel = ProjectPricing,
  AuditLogModel = AuditLog,
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_PRICING", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  async function loadProjectAndVersion(req) {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.vid)) {
      throw httpError(404, "Project or version not found.");
    }
    const project = await ProjectModel.findOne({
      _id: req.params.id,
      workspaceId: req.workspaceId,
    }).lean();
    if (!project || !hasProjectAccess(req.auth, project)) {
      throw httpError(404, "Project not found.");
    }
    const version = await ProjectVersionModel.findOne({
      _id: req.params.vid,
      projectId: project._id,
      workspaceId: req.workspaceId,
    }).lean();
    if (!version) {
      throw httpError(404, "Version not found.");
    }
    return { project, version };
  }

  router.get("/:id/versions/:vid/pricing", async (req, res, next) => {
    try {
      const { project, version } = await loadProjectAndVersion(req);
      const doc = await ProjectPricingModel.findOne({
        workspaceId: req.workspaceId,
        projectId: project._id,
        versionId: version._id,
      }).lean();
      return res.json({ pricing: summarizePricing(doc) });
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/:id/versions/:vid/pricing/calculate",
    requireRole("admin", "manager", "analyst"),
    validateBody(CalculatePricingSchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);
        if (req.body.paymentSchedule) {
          const check = validatePaymentSchedulePercentages(req.body.paymentSchedule);
          if (!check.valid) return next(httpError(400, check.error));
        }

        const rateCards = await RateCardModel.find({ workspaceId: req.workspaceId }).lean();
        const computed = calculateProjectPricing({
          project,
          version,
          rateCards,
          currency: req.body.currency || project.budget?.currency || "INR",
          contingencyPercent: req.body.contingencyPercent,
          taxPercent: req.body.taxPercent,
          discountPercent: req.body.discountPercent,
          activeScenario: req.body.activeScenario,
          paymentSchedule: req.body.paymentSchedule || null,
        });

        const existing = await ProjectPricingModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        let saved;
        if (existing) {
          saved = await ProjectPricingModel.findOneAndUpdate(
            { _id: existing._id, workspaceId: req.workspaceId },
            { $set: { ...computed, updatedBy: req.auth.userId } },
            { new: true }
          );
        } else {
          saved = await ProjectPricingModel.create({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: version._id,
            ...computed,
            createdBy: req.auth.userId,
            updatedBy: req.auth.userId,
          });
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "pricing.calculate",
          resourceType: "project_pricing",
          resourceId: saved._id,
          req,
          metadata: { currency: saved.currency, activeScenario: saved.activeScenario },
        });

        return res.status(201).json({ pricing: summarizePricing(saved) });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.patch(
    "/:id/versions/:vid/pricing",
    requireRole("admin", "manager", "analyst"),
    validateBody(UpdatePricingSchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);
        const existing = await ProjectPricingModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        if (!existing) {
          return next(httpError(404, "Pricing estimate not found. Calculate it first."));
        }

        if (req.body.paymentSchedule) {
          const check = validatePaymentSchedulePercentages(req.body.paymentSchedule);
          if (!check.valid) return next(httpError(400, check.error));
        }

        const rateCards = await RateCardModel.find({ workspaceId: req.workspaceId }).lean();
        const computed = calculateProjectPricing({
          project,
          version,
          rateCards: rateCards.length > 0 ? rateCards : existing.rateCardSnapshot,
          currency: req.body.currency ?? existing.currency,
          contingencyPercent: req.body.contingencyPercent ?? existing.contingencyPercent,
          taxPercent: req.body.taxPercent ?? existing.taxPercent,
          discountPercent: req.body.discountPercent ?? existing.discountPercent,
          activeScenario: req.body.activeScenario ?? existing.activeScenario,
          paymentSchedule: req.body.paymentSchedule ?? existing.paymentSchedule,
        });

        const updated = await ProjectPricingModel.findOneAndUpdate(
          { _id: existing._id, workspaceId: req.workspaceId },
          { $set: { ...computed, updatedBy: req.auth.userId } },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "pricing.update",
          resourceType: "project_pricing",
          resourceId: updated._id,
          req,
          metadata: { activeScenario: updated.activeScenario },
        });

        return res.json({ pricing: summarizePricing(updated) });
      } catch (error) {
        return next(error);
      }
    }
  );

  return router;
}
