import PDFDocument from "pdfkit";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { normalizeLegacyResult } from "../schemas/analysisV2.js";

// Keep legacy v1 helper intact for existing tests and /api/analyses/:id/export.md
export function sections(result) {
  const features = (result.features || []).map(
    (f) => `${f.name} (${f.priority}): "${f.sourceQuote}"`
  );
  return [
    ["Objectives", result.objectives || []],
    ["Features", features],
    ["Technical requirements", result.technicalRequirements || []],
    ["Suggested stack", result.stackSuggestions || []],
    ["Milestones", result.milestones || []],
    ["Clarifications needed from client", result.clarificationQuestions || []],
  ];
}

function isV2Like(result) {
  return Boolean(
    result &&
      typeof result === "object" &&
      (result.schemaVersion === 2 || (result.objectives && !Array.isArray(result.objectives)))
  );
}

export function toV2Markdown(rawResult, title = "Project Analysis") {
  const data = normalizeLegacyResult(rawResult);
  if (!data) return `# ${title}\n\n_No content_\n`;

  const lines = [`# ${title}`, ""];

  lines.push("## Executive Summary");
  lines.push(data.summary || "_None found_");
  if (data.confidence?.score) {
    lines.push("", `Confidence: ${data.confidence.score}%`);
  }
  lines.push("");

  lines.push("## Objectives & KPIs");
  lines.push(
    `- **Primary (${data.objectives.primary.source})**: ${data.objectives.primary.statement}`
  );
  for (const kpi of data.objectives.primary.successMetrics || []) {
    lines.push(`  - KPI: ${kpi}`);
  }
  for (const sec of data.objectives.secondary || []) {
    lines.push(`- **Secondary (${sec.source})**: ${sec.statement}`);
  }
  lines.push("");

  lines.push("## Requested Features");
  if (data.features.requested.length) {
    for (const f of data.features.requested) {
      lines.push(
        `- **${f.id || ""} ${f.name}** (${f.priority}, ${f.relation || "new"}): "${f.sourceQuote}"`
      );
      if (f.description) lines.push(`  - ${f.description}`);
    }
  } else {
    lines.push("_None found_");
  }
  lines.push("");

  lines.push("## Existing Features");
  if (data.features.existing.length) {
    for (const ef of data.features.existing) {
      lines.push(`- **${ef.id} ${ef.name}** [${ef.status}]${ef.notes ? `: ${ef.notes}` : ""}`);
    }
  } else {
    lines.push("_None recorded_");
  }
  lines.push("");

  lines.push("## AI-Suggested Features");
  if (data.features.suggested.length) {
    for (const sf of data.features.suggested) {
      lines.push(
        `- **${sf.id || ""} ${sf.name}** (Complexity: ${sf.complexity}, ${sf.effortDays}d, Decision: ${sf.decision || "pending"}) — ${sf.description}`
      );
    }
  } else {
    lines.push("_None generated_");
  }
  lines.push("");

  lines.push("## Impact on Existing Features");
  if (data.impactOnExisting.length) {
    for (const imp of data.impactOnExisting) {
      lines.push(`- **${imp.existingFeatureId}** (${imp.risk} risk): ${imp.impact}`);
    }
  } else {
    lines.push("_None flagged_");
  }
  lines.push("");

  lines.push("## Technical Requirements");
  if (data.technicalRequirements.length) {
    for (const req of data.technicalRequirements) {
      lines.push(
        `- [${req.category}] (${req.priority}, ${req.source}) ${req.requirement}${req.rationale ? ` — ${req.rationale}` : ""}`
      );
    }
  } else {
    lines.push("_None found_");
  }
  lines.push("");

  lines.push("## Recommended Stack");
  if (data.stack.length) {
    for (const s of data.stack) {
      const alts = s.alternatives?.length ? ` (Alternatives: ${s.alternatives.join(", ")})` : "";
      lines.push(`- **${s.layer}**: ${s.choice} — ${s.reason}${alts}`);
    }
  } else {
    lines.push("_None found_");
  }
  lines.push("");

  lines.push("## Milestones & Schedule");
  lines.push(
    `- Total duration: ${data.milestones.totalDurationDays} days | Total effort: ${data.milestones.totalEffortPersonDays} person-days`
  );
  if (data.milestones.frontendSummary) {
    lines.push(`- ${data.milestones.frontendSummary}`);
  }
  if (data.milestones.phases.length) {
    for (const p of data.milestones.phases) {
      lines.push(
        `- **Phase ${p.order}: ${p.name}** (${p.durationDays} days, Day ${p.startDay}–${p.endDay}, Owner: ${p.ownerRole}) — ${p.description}`
      );
      if (p.clientDependencies?.length) {
        lines.push(`  - Client dependencies: ${p.clientDependencies.join("; ")}`);
      }
    }
  } else {
    lines.push("_None found_");
  }
  lines.push("");

  lines.push("## Asset Requests");
  if (data.assetRequests.length) {
    for (const a of data.assetRequests) {
      lines.push(`- **${a.type}** (${a.necessity}, ${a.status || "requested"}): ${a.reason}`);
    }
  } else {
    lines.push("_None requested_");
  }
  lines.push("");

  lines.push("## Budget Analysis");
  lines.push(`- Stated: ${data.budgetAnalysis.stated || "Not provided"}`);
  lines.push(`- Estimated range: ${data.budgetAnalysis.estimatedRange}`);
  lines.push(`- Feasibility: ${data.budgetAnalysis.feasibility}`);
  if (data.budgetAnalysis.notes) lines.push(`- Notes: ${data.budgetAnalysis.notes}`);
  lines.push("");

  lines.push("## Risks");
  if (data.risks.length) {
    for (const r of data.risks) {
      lines.push(
        `- ${r.risk} (Likelihood: ${r.likelihood}, Impact: ${r.impact}) — Mitigation: ${r.mitigation}`
      );
    }
  } else {
    lines.push("_None identified_");
  }
  lines.push("");

  lines.push("## Assumptions");
  if (data.assumptions.length) {
    for (const a of data.assumptions) lines.push(`- ${a}`);
  } else {
    lines.push("_None listed_");
  }
  lines.push("");

  lines.push("## Clarifications");
  if (data.clarifications.length) {
    for (const c of data.clarifications) {
      lines.push(
        `- [${c.severity || "important"} | ${c.status || "open"} | ${c.category || "scope"}] ${c.question}${c.answer ? ` — Answer: ${c.answer}` : ""}`
      );
    }
  } else {
    lines.push("_None open_");
  }
  lines.push("");

  return lines.join("\n");
}

export function toMarkdown(result, title = "Project Analysis") {
  if (isV2Like(result)) {
    return toV2Markdown(result, title);
  }

  const lines = [`# ${title}`, ""];
  for (const [heading, items] of sections(result)) {
    lines.push(`## ${heading}`);
    if (items.length) {
      for (const item of items) lines.push(`- ${item}`);
    } else {
      lines.push("_None found_");
    }
    lines.push("");
  }
  return lines.join("\n");
}

function csvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv(rawResult, scope = "all") {
  const data = normalizeLegacyResult(rawResult);
  if (!data) return "";
  const rows = [];

  if (scope === "features" || scope === "all") {
    rows.push(["Section", "ID", "Name", "Priority/Complexity", "Status/Relation", "Details"]);
    for (const f of data.features.requested) {
      rows.push([
        "Requested Feature",
        f.id || "",
        f.name,
        f.priority,
        f.relation || "new",
        f.sourceQuote || f.description || "",
      ]);
    }
    for (const ef of data.features.existing) {
      rows.push(["Existing Feature", ef.id, ef.name, "-", ef.status, ef.notes || ""]);
    }
    for (const sf of data.features.suggested) {
      rows.push([
        "AI Suggested Feature",
        sf.id || "",
        sf.name,
        `${sf.complexity} (${sf.effortDays}d)`,
        sf.decision || "pending",
        sf.description || "",
      ]);
    }
  }

  if (scope === "milestones" || scope === "all") {
    if (rows.length > 0) rows.push([]);
    rows.push(["Phase Order", "Phase Name", "Duration (Days)", "Start Day", "End Day", "Owner Role", "Client Dependencies"]);
    for (const p of data.milestones.phases) {
      rows.push([
        p.order,
        p.name,
        p.durationDays,
        p.startDay ?? 0,
        p.endDay ?? p.durationDays,
        p.ownerRole || "",
        (p.clientDependencies || []).join("; "),
      ]);
    }
  }

  return rows.map((row) => row.map(csvCell).join(",")).join("\n");
}

function buildStructuredDocumentBlocks(rawResult, title = "Project Brief") {
  const data = normalizeLegacyResult(rawResult);
  if (!data) return [{ heading: title, lines: ["No analysis content available."] }];

  return [
    {
      heading: "Executive Summary",
      lines: [
        data.summary || "None provided.",
        `Mode: ${data.mode === "change_request" ? "Change Request" : "New Project"} | Confidence: ${data.confidence?.score || 0}%`,
      ],
    },
    {
      heading: "Objectives & KPIs",
      lines: [
        `Primary (${data.objectives.primary.source}): ${data.objectives.primary.statement}`,
        ...(data.objectives.primary.successMetrics || []).map((k) => `KPI: ${k}`),
        ...(data.objectives.secondary || []).map((s) => `Secondary (${s.source}): ${s.statement}`),
      ],
    },
    {
      heading: "Features",
      lines: [
        ...data.features.requested.map(
          (f) => `[Requested ${f.id || ""}] ${f.name} (${f.priority}, ${f.relation}) — "${f.sourceQuote}"`
        ),
        ...data.features.existing.map((e) => `[Existing ${e.id}] ${e.name} (${e.status})`),
        ...data.features.suggested.map(
          (s) => `[AI Suggested ${s.id || ""}] ${s.name} (${s.complexity}, ${s.effortDays}d, ${s.decision}) — ${s.description}`
        ),
      ],
    },
    {
      heading: "Impact on Existing Features",
      lines: data.impactOnExisting.length
        ? data.impactOnExisting.map((i) => `${i.existingFeatureId} (${i.risk}): ${i.impact}`)
        : ["None flagged."],
    },
    {
      heading: "Technical Requirements",
      lines: data.technicalRequirements.length
        ? data.technicalRequirements.map(
            (r) => `[${r.category}] (${r.priority}, ${r.source}) ${r.requirement}`
          )
        : ["None specified."],
    },
    {
      heading: "Recommended Stack",
      lines: data.stack.length
        ? data.stack.map(
            (s) => `${s.layer}: ${s.choice} — ${s.reason} (Alternatives: ${(s.alternatives || []).join(", ") || "None"})`
          )
        : ["None specified."],
    },
    {
      heading: "Milestones & Delivery Schedule",
      lines: [
        `Total duration: ${data.milestones.totalDurationDays} days | Total effort: ${data.milestones.totalEffortPersonDays} person-days`,
        ...(data.milestones.frontendSummary ? [data.milestones.frontendSummary] : []),
        ...data.milestones.phases.map(
          (p) =>
            `${p.order}. ${p.name} — ${p.durationDays} days (Day ${p.startDay}-${p.endDay}, ${p.ownerRole}): ${p.description}`
        ),
      ],
    },
    {
      heading: "Asset Requests",
      lines: data.assetRequests.length
        ? data.assetRequests.map((a) => `${a.type} (${a.necessity}, ${a.status}): ${a.reason}`)
        : ["None requested."],
    },
    {
      heading: "Budget Analysis",
      lines: [
        `Stated: ${data.budgetAnalysis.stated || "Not provided"}`,
        `Estimated Range: ${data.budgetAnalysis.estimatedRange}`,
        `Feasibility: ${data.budgetAnalysis.feasibility}`,
        ...(data.budgetAnalysis.notes ? [`Notes: ${data.budgetAnalysis.notes}`] : []),
      ],
    },
    {
      heading: "Risks & Assumptions",
      lines: [
        ...data.risks.map((r) => `Risk (${r.likelihood}/${r.impact}): ${r.risk} — Mitigation: ${r.mitigation}`),
        ...data.assumptions.map((a) => `Assumption: ${a}`),
      ],
    },
    {
      heading: "Clarifications",
      lines: data.clarifications.length
        ? data.clarifications.map(
            (c) => `[${c.severity}/${c.status}] ${c.question}${c.answer ? ` | Answer: ${c.answer}` : ""}`
          )
        : ["No open clarifications."],
    },
  ];
}

export async function toPdfBuffer(rawResult, title = "Project Brief") {
  const blocks = buildStructuredDocumentBlocks(rawResult, title);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: "A4" });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.fontSize(20).fillColor("#173b67").text(title);
    doc.moveDown(0.5);

    for (const block of blocks) {
      doc.fontSize(13).fillColor("#173b67").text(block.heading);
      doc.moveDown(0.25);
      doc.fontSize(10).fillColor("#172033");
      const lines = block.lines.length ? block.lines : ["None."];
      for (const line of lines) {
        doc.text(`• ${line}`, { indent: 8 });
      }
      doc.moveDown(0.6);
    }

    doc.end();
  });
}

export async function toDocxBuffer(rawResult, title = "Project Brief") {
  const blocks = buildStructuredDocumentBlocks(rawResult, title);
  const children = [
    new Paragraph({
      text: title,
      heading: HeadingLevel.TITLE,
    }),
  ];

  for (const block of blocks) {
    children.push(
      new Paragraph({
        text: block.heading,
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 100 },
      })
    );
    const lines = block.lines.length ? block.lines : ["None."];
    for (const line of lines) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: line })],
          bullet: { level: 0 },
        })
      );
    }
  }

  const doc = new Document({
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}
