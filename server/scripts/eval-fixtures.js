import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AnalysisV2Schema } from "../src/schemas/analysisV2.js";
import { analyzeV2 } from "../src/services/llmV2.js";
import { findUngroundedRequestedFeatures, validateMilestones } from "../src/services/verify.js";

const DEFAULT_FIXTURES_DIR = new URL("../tests/fixtures/", import.meta.url);

function makeFixtureGenerator(fixture) {
  const queues = {
    A: [JSON.stringify(fixture.stageA)],
    B: [JSON.stringify(fixture.stageB)],
    C: [JSON.stringify(fixture.stageC)],
  };
  return async (_sys, _user, meta) => {
    const queue = queues[meta?.stage];
    if (!queue || queue.length === 0) throw new Error(`Missing fixture stage ${meta?.stage}`);
    return queue.shift();
  };
}

/**
 * Evaluates pipeline output quality across fixture benchmarks.
 * Supports `--live` mode when GEMINI_API_KEY is configured, or deterministic fixture mode by default.
 */
export async function runEvaluation({
  fixturesDir = DEFAULT_FIXTURES_DIR,
  live = process.argv.includes("--live"),
  logger = console,
} = {}) {
  const files = readdirSync(fixturesDir).filter((f) => f.endsWith(".json")).sort();
  const rows = [];

  for (const filename of files) {
    const raw = readFileSync(join(fixturesDir instanceof URL ? fixturesDir.pathname.replace(/^\/([A-Za-z]:)/, "$1") : fixturesDir, filename), "utf8");
    const fixture = JSON.parse(raw);

    const start = Date.now();
    const generate = live ? undefined : makeFixtureGenerator(fixture);
    const result = await analyzeV2(fixture.sourceText, {
      mode: fixture.mode,
      budget: fixture.budget || null,
      project: fixture.project || null,
      generate,
    });
    const durationMs = Date.now() - start;

    const schemaOk = AnalysisV2Schema.safeParse(result).success;
    const requested = result.features?.requested || [];
    const ungrounded = findUngroundedRequestedFeatures(requested, fixture.sourceText);
    const groundingRate =
      requested.length === 0
        ? 1
        : Number(((requested.length - ungrounded.length) / requested.length).toFixed(4));

    const milestoneCheck = validateMilestones(result.milestones?.phases || []);
    const phaseDependencyValid = milestoneCheck.errors.length === 0;

    rows.push({
      fixture: filename,
      mode: fixture.mode,
      schemaValid: schemaOk,
      requestedCount: requested.length,
      groundedCount: requested.length - ungrounded.length,
      groundingRate,
      phaseDependencyValid,
      warnings: milestoneCheck.warnings.length,
      durationMs,
    });
  }

  const total = rows.length;
  const schemaPassRate = total ? rows.filter((r) => r.schemaValid).length / total : 1;
  const avgGroundingRate = total
    ? Number((rows.reduce((s, r) => s + r.groundingRate, 0) / total).toFixed(4))
    : 1;
  const depValidRate = total ? rows.filter((r) => r.phaseDependencyValid).length / total : 1;

  const summary = {
    totalFixtures: total,
    mode: live ? "live_gemini" : "fixture_mock",
    schemaValidityRate: schemaPassRate,
    groundingRate: avgGroundingRate,
    phaseDependencyValidityRate: depValidRate,
    results: rows,
  };

  logger.log?.(JSON.stringify(summary, null, 2));
  return summary;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  await import("dotenv/config");
  const summary = await runEvaluation();
  if (
    summary.schemaValidityRate < 1 ||
    summary.groundingRate < 1 ||
    summary.phaseDependencyValidityRate < 1
  ) {
    process.exitCode = 1;
  }
}
