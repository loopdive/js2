// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Enforce file and layer sizes against the change base. Only the overall
// backstop and growth within a weekly layer ceiling can use issue grants.
// Post-merge snapshots serve --all and the no-git fallback. They never
// change the weekly limits set at the direction review.
//
// A final unterminated line also counts toward the file limit.
//
// USAGE
//   pnpm run check:loc-budget               # gate the change-set
//   pnpm run check:loc-budget -- --all      # audit the whole tree against the committed baseline
//   pnpm run check:loc-budget -- --update   # reseed the baseline (post-merge/main only)
//   pnpm run check:loc-budget -- --json     # raw lines of every source
//   pnpm run check:loc-budget -- --layers   # files, raw lines and code lines of each layer

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { baseBlob, allowancesIn, resolveChangeBase } from "./lib/change-scope.mjs";
import { weeklyLimits, weeklyExcess } from "./lib/weekly-limits.mjs";
import {
  layerOf,
  judgeLayers,
  layerGrants,
  layerGrowth,
  LAYERS,
  layerSizes,
  overBudgetReport,
} from "./lib/layer-budget.mjs";
import { rawLines } from "./lib/line-counts.mjs";
import { changedUnits, listSources, readChangeSet } from "./lib/sources.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = "scripts/loc-budget-baseline.json";

const THRESHOLD = 500;
const WEEKLY = "scripts/weekly-layer-limits.json";
const fileLines = (text = "") => rawLines(text) + Number(text.length > 0 && !text.endsWith("\n"));

// Runaway backstop: the most net LOC a single change-set may add across src
// without an explicit `total` allowance.
const TOTAL_HEADROOM = 75000;

const sourceText = (path) => readFileSync(join(REPO_ROOT, path), "utf-8");

/** Raw lines of every source, and their sum. */
function measure() {
  const files = {};
  let total = 0;
  for (const path of listSources(REPO_ROOT)) {
    files[path] = fileLines(sourceText(path));
    total += files[path];
  }
  return { files, total };
}

/** Build a fresh baseline: per-file ceilings for files over THRESHOLD + total ceiling. */
function seedBaseline(measured) {
  const files = {};
  for (const [path, lines] of Object.entries(measured.files).sort()) {
    if (lines > THRESHOLD) files[path] = lines;
  }
  return {
    generated: new Date().toISOString().slice(0, 10),
    threshold: THRESHOLD,
    totalCeiling: measured.total + TOTAL_HEADROOM,
    files,
  };
}

function loadBaseline() {
  const file = join(REPO_ROOT, BASELINE);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return undefined;
  }
}

function currentSizes(growth) {
  const paths = listSources(REPO_ROOT).filter((path) => !growth || growth.get(layerOf(path))?.lines > 0);
  return layerSizes(paths.map((path) => ({ path, text: sourceText(path) })));
}

function checkWeek(base, growth) {
  const limits = weeklyLimits(sourceText(WEEKLY), base ? baseBlob(REPO_ROOT, base, WEEKLY) : undefined);
  if (growth && ![...growth.values()].some(({ lines }) => lines > 0)) return;
  const excess = weeklyExcess(limits, currentSizes(growth), growth);
  if (excess.length) {
    process.stderr.write(["Weekly layer limits exceeded. Reduce the affected layers.", ...excess, ""].join("\n"));
    process.exit(1);
  }
}

function failWith({ regrown, newGiants, totalNote, layersOver = [] }) {
  const out = ["\nLOC budget gate FAILED (#3102):\n"];
  if (regrown.length > 0) {
    out.push(`\n  Files grown past their allowed size:\n`);
    for (const r of regrown.sort((a, b) => b.delta - a.delta)) {
      out.push(`    ${r.path}: ${r.lines} > ${r.ceiling} (+${r.delta})\n`);
    }
  }
  if (newGiants.length > 0) {
    out.push(`\n  New oversized files (crossed the LOC threshold):\n`);
    for (const g of newGiants.sort((a, b) => b.lines - a.lines)) {
      out.push(`    ${g.path}: ${g.lines} (> ${g.threshold}, +${g.delta})\n`);
    }
  }
  if (totalNote) out.push(`\n  ${totalNote}\n`);
  if (regrown.length || newGiants.length)
    out.push("\nSplit oversized files by responsibility. File grants do not apply.\n");
  if (layersOver.length > 0) out.push(`\n${overBudgetReport(layersOver)}\n`);
  process.stderr.write(out.join(""));
  process.exit(1);
}

/** Check individual files and the overall backstop. */
function judgeFiles(sources, allow) {
  const regrown = [];
  const newGiants = [];
  let netDelta = 0;
  for (const { path, before, after } of sources) {
    const prior = fileLines(before);
    const lines = fileLines(after);
    netDelta += lines - prior;
    if (lines <= prior) continue; // shrink/unchanged never faults
    if (prior > THRESHOLD) {
      regrown.push({ path, ceiling: prior, lines, delta: lines - prior });
    } else if (lines > THRESHOLD) {
      newGiants.push({ path, lines, threshold: THRESHOLD, delta: lines - THRESHOLD });
    }
  }
  const totalNote =
    netDelta > TOTAL_HEADROOM && !allow.has("total")
      ? `Change-set adds ${netDelta} net src LOC (> ${TOTAL_HEADROOM} headroom; add \`total\` to loc-budget-allow if intended).`
      : undefined;
  return { regrown, newGiants, netDelta, totalNote };
}

/**
 * Change-scoped gate (#3131): judge ONLY this change-set, against its own
 * base tree — no committed baseline involved. Returns false when the diff
 * against `base` cannot be computed (caller falls back to legacy mode).
 */
function gateScoped(base, how) {
  const changeSet = readChangeSet(REPO_ROOT, base);
  if (changeSet === undefined) return false;
  const { sources, issueFiles } = changeSet;
  const files = judgeFiles(changedUnits(sources), allowancesIn(issueFiles, "loc-budget-allow"));
  const { grants, invalid } = layerGrants(issueFiles);
  const growth = layerGrowth(sources);
  const layers = judgeLayers(growth, grants);
  checkWeek(base, growth);

  for (const declaration of invalid) {
    process.stderr.write(`\nLOC budget gate: ${declaration} lacks a positive count or a reason: it grants nothing.\n`);
  }
  const granted = layers.used;
  if (granted.length > 0) {
    process.stdout.write(
      `\nLOC budget gate: intentional growth allowed by this change-set's issue file:\n${granted.join("\n")}\n`,
    );
  }
  if (files.regrown.length > 0 || files.newGiants.length > 0 || files.totalNote || layers.over.length > 0) {
    failWith({ ...files, layersOver: layers.over });
  }
  process.stdout.write(
    `\nLOC budget gate: OK — no unallowed growth in ${sources.length} changed src file(s) ` +
      `(base: ${how}, net ${files.netDelta >= 0 ? "+" : ""}${files.netDelta} LOC).\n` +
      `Layer budget: OK — code lines ${layers.summary}.\n`,
  );
  return true;
}

/**
 * Legacy whole-tree gate against the committed baseline — used by `--all`
 * and when no git base is resolvable at all. The baseline is kept fresh by
 * the post-merge writer (baseline-summary-sync).
 */
function gateLegacy(auditAll) {
  checkWeek();
  const baseline = loadBaseline();
  if (!baseline) {
    process.stderr.write(`No baseline at ${BASELINE}. Run with --update to create it.\n`);
    process.exit(1);
  }
  const measured = measure();
  const threshold = Math.min(THRESHOLD, baseline.threshold ?? THRESHOLD);
  const baseFiles = baseline.files ?? {};

  const regrown = [];
  const newGiants = [];

  for (const [path, lines] of Object.entries(measured.files)) {
    if (path in baseFiles) {
      if (lines > baseFiles[path])
        regrown.push({ path, ceiling: baseFiles[path], lines, delta: lines - baseFiles[path] });
    } else if (lines > threshold) {
      newGiants.push({ path, lines, threshold, delta: lines - threshold });
    }
  }

  const totalCeiling = baseline.totalCeiling ?? measured.total + TOTAL_HEADROOM;
  const totalOver = measured.total > totalCeiling;

  if (regrown.length > 0 || newGiants.length > 0 || totalOver) {
    failWith({
      regrown,
      newGiants,
      totalNote: totalOver ? `Total src LOC ${measured.total} exceeds ceiling ${totalCeiling}.` : undefined,
    });
  }

  process.stdout.write(
    `\nLOC budget gate: OK — no regrowth in whole tree${auditAll ? " (--all)" : " (no git base — committed-baseline mode)"}. ` +
      `${Object.keys(baseFiles).length} files tracked, total src ${measured.total}/${totalCeiling}.\n`,
  );
}

/** `--update`: reseed the committed baseline from the tree (post-merge/main only). */
function reseedBaseline() {
  const measured = measure();
  const prev = loadBaseline();
  const next = seedBaseline(measured);
  // Idempotent modulo the date: the post-merge writers run this on every
  // push to main / hourly — skip the write when only `generated` would
  // change so stable-main refreshes don't churn commits.
  if (
    prev &&
    prev.threshold === next.threshold &&
    prev.totalCeiling === next.totalCeiling &&
    JSON.stringify(prev.files) === JSON.stringify(next.files)
  ) {
    process.stdout.write(`Baseline ${BASELINE} already current (only the date would change) — not rewritten.\n`);
    return;
  }
  writeFileSync(join(REPO_ROOT, BASELINE), JSON.stringify(next, null, 2) + "\n", "utf-8");
  process.stdout.write(
    `Reseeded ${BASELINE}: ${Object.keys(next.files).length} files > ${THRESHOLD} LOC, ` +
      `total ceiling ${next.totalCeiling} (current ${measured.total}).\n`,
  );
}

/** `--layers`: the size of each layer today. */
function reportLayers() {
  const sizes = currentSizes();
  const limits = weeklyLimits(sourceText(WEEKLY));
  const what = new Map([...LAYERS.map((layer) => [layer.id, layer.what]), ["unbudgeted", "everything else"]]);
  const cell = (value, width) => String(value).padStart(width);
  process.stdout.write(`layer        files    lines  code lines   weekly cap\n`);
  for (const [id, { files, raw, code }] of sizes) {
    process.stdout.write(
      `${id.padEnd(10)} ${cell(files, 7)} ${cell(raw, 8)} ${cell(code, 11)} ${cell(limits[id] ?? "-", 12)}  ${what.get(id)}\n`,
    );
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--update")) return reseedBaseline();
  if (args.has("--layers")) return reportLayers();
  if (args.has("--json")) {
    process.stdout.write(JSON.stringify(measure(), null, 2) + "\n");
    return;
  }

  const auditAll = args.has("--all");
  if (!auditAll) {
    const { base, how } = resolveChangeBase(REPO_ROOT);
    if (base && gateScoped(base, how)) return;
  }
  gateLegacy(auditAll);
}

main();
