// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/check-loc-budget.mjs — the line budgets of `src/` (#3102, reworked #3131, layers #10761).
//
// WHY THIS EXISTS
// ---------------
// Splitting the codegen god-files never sticks: every past split regrew because
// nothing structurally stops new code from landing in the biggest file.
// The old compiler's `src/codegen/index.ts` went 14,344 (#1013 split, Apr 10) →
// 6,368 (#1172 audit, Apr 25) → 16,565 (Jul 9). In the 12 days to 2026-07-09 four files absorbed
// +7.1k LOC. See plan/log/compiler-consolidation-plan.md §1.2.
// One level up the same happened: every file stayed under its ceiling, and the compiler's core still grew by
// 187,000 lines (+51 %) between 2026-12-23 and 2026-12-31. Hence the budget per layer (#10761).
//
// THE RULES. A change-set fails when it
//   1. grows a file that was over 1,500 lines at the base, or pushes a file over 1,500 lines;
//   2. adds code lines to a layer of the compiler (scripts/lib/layer-budget.mjs: middle, built-ins, output);
//   3. adds more than 75,000 lines to `src/` in all, the backstop against sprawl below the other two.
// Nothing demands shrinkage: every file and layer is grandfathered at its size on the base, and a shrink is banked
// by merging it, because the next change-set's base already contains it.
//
// INTENTIONAL GROWTH is granted per change-set, in the YAML frontmatter of its own plan/issues/*.md file (visible in
// the diff, and no shared file to conflict on):
//   loc-budget-allow:              # rules 1 and 3: the paths that may grow; `total` lifts the backstop
//     - src/ir/from-ast.ts
//   layer-budget-allow-middle:     # rule 2, one key per layer: a number and why it cannot be offset
//     count: 412
//     reason: "2026-12-31: ..."
//
// CHANGE-SCOPED AND SELF-CONTAINED (merge-queue AND merge-conflict safe).
// When a diff base is resolvable (see scripts/lib/change-scope.mjs), the gate derives everything from git: it reads
// the changed sources at the base and in the working tree, and nothing else. The committed baseline
// (scripts/loc-budget-baseline.json) is NOT consulted on this path, and PRs must NOT commit changes to it. #3131
// removed the per-PR `--update` bump: because that bump was a whole-tree snapshot, every merge to main re-conflicted
// every open PR on the one shared file (the churn that held the #2835 stack — 4 re-merges for a +12 LOC PR). The
// baseline is refreshed post-merge on main only (baseline-summary-sync is the sole writer) and serves the `--all`
// audit plus the no-git fallback, which know rule 1 and a ceiling on the total.
//
// Raw lines match `wc -l`, so the baseline is reproducible with
// `find src -name '*.ts' ! -name '*.d.ts' | xargs wc -l`. Code lines: scripts/lib/line-counts.mjs.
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
import { allowancesIn, resolveChangeBase } from "./lib/change-scope.mjs";
import { judgeLayers, layerGrants, layerGrowth, LAYERS, layerSizes, overBudgetReport } from "./lib/layer-budget.mjs";
import { rawLines } from "./lib/line-counts.mjs";
import { listSources, readChangeSet } from "./lib/sources.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = "scripts/loc-budget-baseline.json";

// A file crossing this many lines becomes a tracked god-file. 1,500 LOC is the
// point past which a single-file module stops being reviewable in one sitting.
const THRESHOLD = 1500;
// Runaway backstop: the most net LOC a single change-set may add across src
// without an explicit `total` allowance.
const TOTAL_HEADROOM = 75000;

const sourceText = (path) => readFileSync(join(REPO_ROOT, path), "utf-8");

/** Raw lines of every source, and their sum. */
function measure() {
  const files = {};
  let total = 0;
  for (const path of listSources(REPO_ROOT)) {
    files[path] = rawLines(sourceText(path));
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

const FILE_ADVICE =
  `Add code to the subsystem module, not the barrel/driver. See\n` +
  `plan/log/compiler-consolidation-plan.md. If the growth is genuinely intended,\n` +
  `grant THIS change-set an allowance: list the path(s) under a\n` +
  `\`loc-budget-allow:\` key in the YAML frontmatter of this PR's own issue\n` +
  `file (any plan/issues/*.md the PR adds or modifies), e.g.\n\n` +
  `  loc-budget-allow:\n` +
  `    - src/ir/from-ast.ts\n\n` +
  `Do NOT commit changes to ${BASELINE} in a PR — the\n` +
  `baseline is refreshed post-merge on main only (#3131; the per-PR bump\n` +
  `made every open PR merge-conflict on that file).\n`;

function failWith({ regrown, newGiants, totalNote, layersOver = [] }) {
  const out = ["\nLOC budget gate FAILED (#3102):\n"];
  if (regrown.length > 0) {
    out.push(`\n  God-files grown past their allowed size:\n`);
    for (const r of regrown.sort((a, b) => b.delta - a.delta)) {
      out.push(`    ${r.path}: ${r.lines} > ${r.ceiling} (+${r.delta})\n`);
    }
  }
  if (newGiants.length > 0) {
    out.push(`\n  New god-files (crossed the LOC threshold):\n`);
    for (const g of newGiants.sort((a, b) => b.lines - a.lines)) {
      out.push(`    ${g.path}: ${g.lines} (> ${g.threshold}, +${g.delta})\n`);
    }
  }
  if (totalNote) out.push(`\n  ${totalNote}\n`);
  if (regrown.length > 0 || newGiants.length > 0 || totalNote) out.push(`\n${FILE_ADVICE}`);
  if (layersOver.length > 0) out.push(`\n${overBudgetReport(layersOver)}\n`);
  process.stderr.write(out.join(""));
  process.exit(1);
}

/** Rules 1 and 3 over a change-set: the files that regrew or crossed the threshold, the grants in use, the net. */
function judgeFiles(sources, allow) {
  const regrown = [];
  const newGiants = [];
  const granted = [];
  let netDelta = 0;
  for (const { path, before, after } of sources) {
    const prior = rawLines(before ?? "");
    const lines = rawLines(after ?? "");
    netDelta += lines - prior;
    if (lines <= prior) continue; // shrink/unchanged never faults
    if (allow.has(path)) {
      granted.push(`    ${path}: ${prior} → ${lines} (+${lines - prior}) granted by ${allow.get(path).join(", ")}`);
    } else if (prior > THRESHOLD) {
      regrown.push({ path, ceiling: prior, lines, delta: lines - prior });
    } else if (lines > THRESHOLD) {
      newGiants.push({ path, lines, threshold: THRESHOLD, delta: lines - THRESHOLD });
    }
  }
  const totalNote =
    netDelta > TOTAL_HEADROOM && !allow.has("total")
      ? `Change-set adds ${netDelta} net src LOC (> ${TOTAL_HEADROOM} headroom; add \`total\` to loc-budget-allow if intended).`
      : undefined;
  return { regrown, newGiants, granted, netDelta, totalNote };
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
  const files = judgeFiles(sources, allowancesIn(issueFiles, "loc-budget-allow"));
  const { grants, invalid } = layerGrants(issueFiles);
  const layers = judgeLayers(layerGrowth(sources), grants);

  for (const declaration of invalid) {
    process.stderr.write(`\nLOC budget gate: ${declaration} lacks a positive count or a reason: it grants nothing.\n`);
  }
  const granted = [...files.granted, ...layers.used];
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
  const baseline = loadBaseline();
  if (!baseline) {
    process.stderr.write(`No baseline at ${BASELINE}. Run with --update to create it.\n`);
    process.exit(1);
  }
  const measured = measure();
  const threshold = baseline.threshold ?? THRESHOLD;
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
  const sizes = layerSizes(listSources(REPO_ROOT).map((path) => ({ path, text: sourceText(path) })));
  const what = new Map([...LAYERS.map((layer) => [layer.id, layer.what]), ["unbudgeted", "everything else"]]);
  const cell = (value, width) => String(value).padStart(width);
  process.stdout.write(`layer        files    lines  code lines\n`);
  for (const [id, { files, raw, code }] of sizes) {
    process.stdout.write(`${id.padEnd(10)} ${cell(files, 7)} ${cell(raw, 8)} ${cell(code, 11)}  ${what.get(id)}\n`);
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
