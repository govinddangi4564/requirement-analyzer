import { z } from "zod";
import { BUILT_IN_TEMPLATE_KEYS } from "../models/AnalysisTemplate.js";
import { PROJECT_TYPE_CHECKLISTS } from "./quality.js";

export const BUILT_IN_TEMPLATES = [
  {
    id: "builtin_web_app",
    name: "Standard Web Application",
    projectType: "web_app",
    description: "Responsive SPA/SSR web application with role-based auth and cloud deployment.",
    checklistAreas: PROJECT_TYPE_CHECKLISTS.web_app,
    defaultPhases: [
      "Discovery & requirement sign-off",
      "UI/UX design",
      "Frontend development",
      "Backend/API development",
      "Database & migrations",
      "QA & security testing",
      "Launch & handover",
    ],
    defaultStackHints: ["React", "Node.js", "PostgreSQL / MongoDB"],
    questionBank: [
      "What are the target desktop & mobile browser support requirements?",
      "Is SSO (Google/Okta/SAML) required for workspace sign-in?",
    ],
    isBuiltIn: true,
  },
  {
    id: "builtin_mobile_app",
    name: "Mobile App (iOS & Android)",
    projectType: "mobile_app",
    description: "Cross-platform mobile application with push notifications, offline sync, and store release.",
    checklistAreas: PROJECT_TYPE_CHECKLISTS.mobile_app,
    defaultPhases: [
      "Discovery & mobile UX flows",
      "Mobile UI/UX prototypes",
      "Frontend mobile development",
      "Backend API & push notification service",
      "Offline sync & device testing",
      "App Store / Play Store submission & launch",
    ],
    defaultStackHints: ["React Native / Flutter", "Node.js", "Firebase Cloud Messaging"],
    questionBank: [
      "Are offline mode and local caching required on mobile devices?",
      "Do you already own Apple Developer and Google Play Console accounts?",
    ],
    isBuiltIn: true,
  },
  {
    id: "builtin_ecommerce",
    name: "E-Commerce Storefront",
    projectType: "ecommerce",
    description: "Online commerce with product catalog, cart, payment gateway, GST invoicing, and order fulfillment.",
    checklistAreas: PROJECT_TYPE_CHECKLISTS.ecommerce,
    defaultPhases: [
      "Discovery & catalog modeling",
      "Storefront UI/UX design",
      "Frontend storefront development",
      "Cart, payment gateway & inventory backend",
      "Shipping, tax & webhook integrations",
      "Load, checkout QA & UAT",
      "Go-live",
    ],
    defaultStackHints: ["React / Next.js", "Node.js", "Razorpay / Stripe", "Redis"],
    questionBank: [
      "Which payment gateways and currencies must be supported at launch?",
      "Does order fulfillment sync with a warehouse or shipping aggregator (e.g., Shiprocket)?",
    ],
    isBuiltIn: true,
  },
  {
    id: "builtin_saas",
    name: "Multi-Tenant B2B SaaS",
    projectType: "saas",
    description: "Tenant-isolated SaaS platform with RBAC, subscriptions, audit logs, and usage quotas.",
    checklistAreas: PROJECT_TYPE_CHECKLISTS.saas,
    defaultPhases: [
      "Discovery & tenant isolation architecture",
      "UI/UX system design",
      "Frontend dashboard development",
      "Multi-tenant backend & billing API",
      "Security hardening, RBAC & audit logs",
      "QA, UAT & SaaS launch",
    ],
    defaultStackHints: ["React", "Node.js", "Stripe Billing", "PostgreSQL / MongoDB"],
    questionBank: [
      "Are enterprise features like SAML SSO, custom roles, and audit logs needed in v1?",
      "What subscription tiers or seat/usage quotas will billing enforce?",
    ],
    isBuiltIn: true,
  },
  {
    id: "builtin_internal_tool",
    name: "Internal Operations Tool",
    projectType: "internal_tool",
    description: "Back-office workflow portal for internal operations, approvals, and CSV/PDF reporting.",
    checklistAreas: PROJECT_TYPE_CHECKLISTS.internal_tool,
    defaultPhases: [
      "Discovery & workflow mapping",
      "Admin UI wireframes",
      "Frontend operations portal",
      "Backend workflow & import/export API",
      "UAT & team onboarding",
    ],
    defaultStackHints: ["React", "Express", "PostgreSQL"],
    questionBank: [
      "Which internal departments need distinct approval permissions?",
      "Does data need to import/export from existing spreadsheets or legacy databases?",
    ],
    isBuiltIn: true,
  },
  {
    id: "builtin_erp_crm",
    name: "ERP / CRM System",
    projectType: "erp_crm",
    description: "Enterprise CRM/ERP platform with lead pipelines, invoicing, legacy data migration, and audit trails.",
    checklistAreas: [
      "authentication",
      "authorization_roles",
      "admin_panel",
      "analytics_reporting",
      "backups_recovery",
      "security_compliance",
    ],
    defaultPhases: [
      "Discovery & ERP entity mapping",
      "UI/UX role dashboards",
      "Frontend CRM/ERP views",
      "Backend core & third-party ERP connectors",
      "Database & legacy data migration",
      "Security compliance & UAT",
    ],
    defaultStackHints: ["React", "Node.js", "PostgreSQL", "Background Job Queue"],
    questionBank: [
      "What legacy CRM/ERP database formats must be migrated before cutover?",
      "Are field-level audit logs and tax-compliant invoice templates required?",
    ],
    isBuiltIn: true,
  },
  {
    id: "builtin_ai_ml",
    name: "AI / LLM Powered Product",
    projectType: "ai_ml",
    description: "AI application featuring grounded prompts, human-in-the-loop review, quotas, and evaluation harnesses.",
    checklistAreas: PROJECT_TYPE_CHECKLISTS.ai_ml,
    defaultPhases: [
      "Discovery & prompt/eval design",
      "UI/UX with streaming progress",
      "Frontend application",
      "AI orchestration & quota backend",
      "Grounding validation & eval harness",
      "Security, PII redaction & launch",
    ],
    defaultStackHints: ["React", "Node.js", "Gemini API", "Structured JSON Schema Validation"],
    questionBank: [
      "What daily token/cost quotas and fallback behaviors should trigger under rate limits?",
      "Does output require strict citation grounding or PII redaction prior to LLM submission?",
    ],
    isBuiltIn: true,
  },
];

export const TemplatePayloadSchema = z.object({
  name: z.string().trim().min(1, "Template name is required.").max(140),
  projectType: z.enum(BUILT_IN_TEMPLATE_KEYS).default("web_app"),
  description: z.string().trim().max(600).optional().default(""),
  checklistAreas: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  defaultPhases: z.array(z.string().trim().min(1).max(160)).max(25).default([]),
  defaultStackHints: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  questionBank: z.array(z.string().trim().min(1).max(400)).max(25).default([]),
});

export async function resolveAnalysisTemplate({
  templateId,
  workspaceId,
  AnalysisTemplateModel,
} = {}) {
  if (!templateId) return null;
  const builtIn = BUILT_IN_TEMPLATES.find((t) => t.id === templateId || t.projectType === templateId);
  if (builtIn) return builtIn;

  if (!AnalysisTemplateModel || !workspaceId) return null;
  const custom = await AnalysisTemplateModel.findOne({
    _id: templateId,
    workspaceId,
  }).lean();
  if (!custom) return null;

  return {
    id: String(custom._id),
    name: custom.name,
    projectType: custom.projectType,
    description: custom.description || "",
    checklistAreas: custom.checklistAreas || [],
    defaultPhases: custom.defaultPhases || [],
    defaultStackHints: custom.defaultStackHints || [],
    questionBank: custom.questionBank || [],
    isBuiltIn: false,
  };
}

export function buildTemplatePromptContext(template, workspaceSettings = {}) {
  if (!template && (!workspaceSettings?.preferredStack?.length && !workspaceSettings?.terminologyLabel)) {
    return null;
  }
  return {
    ...(template
      ? {
          templateName: template.name,
          projectType: template.projectType,
          recommendedPhases: template.defaultPhases || [],
          recommendedStackHints: template.defaultStackHints || [],
          discoveryQuestionBank: template.questionBank || [],
        }
      : {}),
    preferredStack: workspaceSettings?.preferredStack || [],
    terminologyLabel: workspaceSettings?.terminologyLabel || "phase",
  };
}
