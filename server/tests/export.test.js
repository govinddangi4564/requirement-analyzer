import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { toCsv, toDocxBuffer, toMarkdown, toPdfBuffer } from "../src/services/export.js";
import { extractText } from "../src/services/ingest.js";
import { finalizeAnalysisV2 } from "../src/schemas/analysisV2.js";
import { makeAnalysis } from "./helpers.js";

function makeV2Fixture() {
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/d2c-hinglish-new.json", import.meta.url), "utf8")
  );
  return finalizeAnalysisV2({
    stageA: fixture.stageA,
    stageB: fixture.stageB,
    stageC: fixture.stageC,
    mode: fixture.mode,
  });
}

test("markdown contains sections and features", () => {
  const markdown = toMarkdown(makeAnalysis(), "Bakery");
  assert.match(markdown, /^# Bakery/);
  assert.match(markdown, /## Objectives/);
  assert.match(markdown, /## Clarifications needed from client/);
  assert.match(markdown, /Login \(Must\)/);
});

test("empty sections are marked", () => {
  const analysis = makeAnalysis();
  analysis.milestones = [];
  assert.match(toMarkdown(analysis), /_None found_/);
});

test("v2 markdown contains all v2 sections and frontend estimate", () => {
  const v2 = makeV2Fixture();
  const md = toMarkdown(v2, "D2C Storefront");
  assert.match(md, /## Executive Summary/);
  assert.match(md, /## Objectives & KPIs/);
  assert.match(md, /## Requested Features/);
  assert.match(md, /## AI-Suggested Features/);
  assert.match(md, /## Technical Requirements/);
  assert.match(md, /## Recommended Stack/);
  assert.match(md, /## Milestones & Schedule/);
  assert.match(md, /Frontend work completed in 10 days/);
  assert.match(md, /## Asset Requests/);
  assert.match(md, /## Budget Analysis/);
  assert.match(md, /## Risks/);
  assert.match(md, /## Assumptions/);
  assert.match(md, /## Clarifications/);
});

test("csv export outputs features and milestones with proper escaping", () => {
  const v2 = makeV2Fixture();
  const csvAll = toCsv(v2, "all");
  assert.match(csvAll, /Requested Feature,F-001,OTP Customer Authentication/);
  assert.match(csvAll, /Phase Order,Phase Name,Duration \(Days\)/);
  assert.match(csvAll, /3,Frontend development,10/);

  const csvFeatures = toCsv(v2, "features");
  assert.doesNotMatch(csvFeatures, /Phase Order/);
});

test("pdf export generates a readable PDF containing all v2 sections", async () => {
  const v2 = makeV2Fixture();
  const buffer = await toPdfBuffer(v2, "D2C Storefront PDF");
  assert.ok(Buffer.isBuffer(buffer));
  assert.equal(buffer.subarray(0, 5).toString("utf8"), "%PDF-");

  const extracted = await extractText("brief.pdf", buffer);
  assert.match(extracted, /D2C Storefront PDF/);
  assert.match(extracted, /Executive Summary/);
  assert.match(extracted, /Objectives & KPIs/);
  assert.match(extracted, /OTP Customer Authentication/);
  assert.match(extracted, /Frontend work completed in 10 days/);
  assert.match(extracted, /Budget Analysis/);
  assert.match(extracted, /Clarifications/);
});

test("docx export generates a readable Word document containing all v2 sections", async () => {
  const v2 = makeV2Fixture();
  const buffer = await toDocxBuffer(v2, "D2C Storefront DOCX");
  assert.ok(Buffer.isBuffer(buffer));
  assert.equal(buffer.subarray(0, 2).toString("utf8"), "PK");

  const extracted = await extractText("brief.docx", buffer);
  assert.match(extracted, /D2C Storefront DOCX/);
  assert.match(extracted, /Executive Summary/);
  assert.match(extracted, /Objectives & KPIs/);
  assert.match(extracted, /OTP Customer Authentication/);
  assert.match(extracted, /Frontend work completed in 10 days/);
  assert.match(extracted, /Budget Analysis/);
  assert.match(extracted, /Clarifications/);
});
