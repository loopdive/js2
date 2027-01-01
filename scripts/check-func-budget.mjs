// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Measure the inclusive span of each function, including nested functions.
// A function above 80 lines can only shrink. Its key is the file, qualified
// name and source ordinal for duplicate names. Each merge banks reductions
// for the next change. Only whole-tree audits need the post-merge baseline.
//
// USAGE
//   pnpm run check:func-budget                           # gate the change-set
//   pnpm run check:func-budget -- --all                  # audit the whole tree
//   pnpm run check:func-budget -- --update               # reseed (post-merge/main only)
//   pnpm run check:func-budget -- --update-on-decrease   # gate, bank decreases
//   pnpm run check:func-budget -- --json                 # machine-readable snapshot

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { resolveChangeBase } from "./lib/change-scope.mjs";
import { changedUnits, listSources, readChangeSet } from "./lib/sources.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const BASELINE = "scripts/func-budget-baseline.json";
const BASELINE_PATH = join(REPO_ROOT, BASELINE);

const THRESHOLD = 80;

function propName(name) {
  if (!name) return "<anon>";
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return "[computed]";
  return "<anon>";
}

/** Best-effort name for an anonymous function/arrow from its binding site. */
function contextualName(node) {
  const p = node.parent;
  if (!p) return "<anonymous>";
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
  if (ts.isPropertyAssignment(p) && p.name) return propName(p.name);
  if (ts.isPropertyDeclaration(p) && p.name) return propName(p.name);
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    if (ts.isIdentifier(p.left)) return p.left.text;
    if (ts.isPropertyAccessExpression(p.left)) return p.left.name.text;
  }
  return "<anonymous>";
}

/** The human-readable (unqualified-by-ordinal) name of a function unit. */
function functionName(node, className) {
  if (ts.isConstructorDeclaration(node)) return `${className ?? "<class>"}.constructor`;
  if (ts.isMethodDeclaration(node)) return className ? `${className}.${propName(node.name)}` : propName(node.name);
  if (ts.isGetAccessorDeclaration(node)) {
    const n = `get ${propName(node.name)}`;
    return className ? `${className}.${n}` : n;
  }
  if (ts.isSetAccessorDeclaration(node)) {
    const n = `set ${propName(node.name)}`;
    return className ? `${className}.${n}` : n;
  }
  if (ts.isFunctionDeclaration(node)) return node.name?.text ?? "<default export>";
  if (ts.isFunctionExpression(node)) return node.name?.text ?? contextualName(node);
  if (ts.isArrowFunction(node)) return contextualName(node);
  return "<anonymous>";
}

/** Exclude overload signatures and declarations without implementations. */
function isFunctionUnit(node) {
  return ts.isFunctionLike(node) && node.body !== undefined;
}

/**
 * Parse `text` as `relPath` and return Map<functionKey, lineSpan> for every
 * function unit (nested included, each measured independently). The key is
 * `"<relPath>::<name>"`, with a `#N` ordinal for same-name collisions in
 * source order. Exported for unit testing.
 */
export function collectFunctionSizes(text, relPathStr) {
  const sf = ts.createSourceFile(relPathStr, text, ts.ScriptTarget.Latest, /*setParentNodes*/ true);
  const sizes = new Map();
  const ordinals = new Map();

  const keyFor = (name) => {
    const base = `${relPathStr}::${name}`;
    const n = (ordinals.get(base) ?? 0) + 1;
    ordinals.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };

  const span = (node) => {
    const startLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line;
    return endLine - startLine + 1;
  };

  const walk = (node, className) => {
    let cn = className;
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      cn = node.name?.text ?? "<anonymous class>";
    }
    if (isFunctionUnit(node)) {
      sizes.set(keyFor(functionName(node, className)), span(node));
    }
    ts.forEachChild(node, (child) => walk(child, cn));
  };
  walk(sf, undefined);
  return sizes;
}

/** Whole-tree measurement: Map<functionKey, size> across every src .ts file. */
function measure() {
  const functions = {};
  for (const path of listSources(REPO_ROOT)) {
    const text = readFileSync(join(REPO_ROOT, path), "utf-8");
    for (const [key, size] of collectFunctionSizes(text, path)) functions[key] = size;
  }
  return { functions };
}

/** Build a fresh baseline: only functions over THRESHOLD (the grandfathered set). */
export function seedBaseline(measured, previous) {
  const functions = {};
  for (const [key, size] of Object.entries(measured.functions).sort()) {
    // During a threshold migration, never forgive existing regrowth.
    if (size > THRESHOLD) functions[key] = Math.min(size, previous?.functions[key] ?? size);
  }
  return {
    generated: new Date().toISOString().slice(0, 10),
    threshold: THRESHOLD,
    functions,
  };
}

function loadBaseline() {
  if (!existsSync(BASELINE_PATH)) return undefined;
  try {
    return JSON.parse(readFileSync(BASELINE_PATH, "utf-8"));
  } catch {
    return undefined;
  }
}

function writeBaseline(baseline) {
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n", "utf-8");
}

function failWith({ regrown, newGiants }) {
  process.stderr.write("\nFunction budget gate FAILED (#3400 / R-FUNC):\n");
  if (regrown.length > 0) {
    process.stderr.write(`\n  Functions grown past their allowed size:\n`);
    for (const r of regrown.sort((a, b) => b.delta - a.delta)) {
      process.stderr.write(`    ${r.key}: ${r.size} > ${r.ceiling} (+${r.delta})\n`);
    }
  }
  if (newGiants.length > 0) {
    process.stderr.write(`\n  New over-budget functions (crossed the ${THRESHOLD}-LOC threshold):\n`);
    for (const g of newGiants.sort((a, b) => b.size - a.size)) {
      process.stderr.write(`    ${g.key}: ${g.size} (> ${THRESHOLD}, +${g.delta})\n`);
    }
  }
  process.stderr.write("\nExtract smaller functions by responsibility. Function grants do not apply.\n");
  process.exit(1);
}

/** Compare a file's functions with the base and collect reductions for banking. */
export function classifyFunctionChanges(curFns, baseFns, threshold = THRESHOLD) {
  const regrown = [];
  const newGiants = [];
  const shrunk = [];
  for (const [key, size] of curFns) {
    const prior = baseFns.get(key); // undefined ⇒ new function
    if (prior !== undefined && size < prior) shrunk.push([key, size]);
    if (prior !== undefined && size <= prior) continue; // shrink/unchanged never faults
    if (prior !== undefined && prior > threshold) {
      regrown.push({ key, ceiling: prior, size, delta: size - prior });
    } else if (size > threshold) {
      // Newly crossed the threshold (prior <= threshold) or brand-new over it.
      newGiants.push({ key, size, delta: size - threshold });
    }
  }
  return { regrown, newGiants, shrunk };
}

/**
 * Change-scoped gate (#3131): judge ONLY this change-set, against its own base
 * tree — no committed baseline involved. Returns false when the diff against
 * `base` cannot be computed (caller falls back to legacy mode).
 */
function gateScoped(base, how, mode) {
  const changeSet = readChangeSet(REPO_ROOT, base);
  if (changeSet === undefined) return false;

  const regrown = [];
  const newGiants = [];
  const shrunk = []; // for --update-on-decrease banking

  const moves = new Map();
  for (const { path, before, after } of changedUnits(changeSet.sources, moves)) {
    const curFns = after === undefined ? new Map() : collectFunctionSizes(after, path); // deleted by this change-set
    const baseFns = before === undefined ? new Map() : collectFunctionSizes(before, path);

    const v = classifyFunctionChanges(curFns, baseFns);
    regrown.push(...v.regrown);
    newGiants.push(...v.newGiants);
    shrunk.push(...v.shrunk);
  }

  if (regrown.length > 0 || newGiants.length > 0) {
    failWith({ regrown, newGiants });
  }

  if (mode === "update-on-decrease" && (shrunk.length || moves.size)) bankDecreases(new Map(shrunk), moves);

  process.stdout.write(
    `\nFunction budget gate: OK — no unallowed growth in ${changeSet.sources.length} changed src file(s) (base: ${how}).\n`,
  );
  return true;
}

/**
 * Legacy whole-tree gate against the committed baseline — used by `--all` and
 * when no git base is resolvable. The baseline is kept fresh by the post-merge
 * writer (baseline-summary-sync).
 */
function gateLegacy(measured, mode, auditAll) {
  const baseline = loadBaseline();
  if (!baseline) {
    process.stderr.write(`No baseline at ${BASELINE}. Run with --update to create it.\n`);
    process.exit(1);
  }
  const threshold = Math.min(THRESHOLD, baseline.threshold ?? THRESHOLD);
  const baseFns = baseline.functions ?? {};

  const regrown = [];
  const newGiants = [];

  for (const [key, size] of Object.entries(measured.functions)) {
    if (key in baseFns) {
      if (size > baseFns[key]) regrown.push({ key, ceiling: baseFns[key], size, delta: size - baseFns[key] });
    } else if (size > threshold) {
      newGiants.push({ key, size, delta: size - threshold });
    }
  }

  if (regrown.length > 0 || newGiants.length > 0) failWith({ regrown, newGiants });

  if (mode === "update-on-decrease") bankDecreases(new Map(Object.entries(measured.functions)));

  process.stdout.write(
    `\nFunction budget gate: OK — no regrowth in whole tree${auditAll ? " (--all)" : " (no git base — committed-baseline mode)"}. ` +
      `${Object.keys(baseFns).length} functions tracked (> ${threshold} LOC).\n`,
  );
}

/**
 * Bank shrinkage into the committed baseline: LOWER the ceilings of shrunk
 * functions (never raise, so unrelated drift is not silently banked). A
 * function that dropped to/below THRESHOLD is removed from the baseline
 * entirely (it is no longer tracked). Post-merge writer / local use only — PRs
 * must not commit the result (#3131).
 */
function bankDecreases(currentSizes, moves = new Map()) {
  const baseline = loadBaseline();
  if (!baseline) return;
  const baseFns = baseline.functions ?? {};
  const threshold = Math.min(THRESHOLD, baseline.threshold ?? THRESHOLD);
  const nextFns = { ...baseFns };
  let any = false;
  for (const [key, size] of Object.entries(baseFns)) {
    const split = key.indexOf("::");
    const path = moves.get(key.slice(0, split));
    if (!path) continue;
    const target = path + key.slice(split);
    nextFns[target] = Math.min(nextFns[target] ?? size, size);
    delete nextFns[key];
    any = true;
  }
  for (const [key, size] of currentSizes) {
    if (key in nextFns && size < nextFns[key]) {
      if (size > threshold) nextFns[key] = size;
      else delete nextFns[key]; // shrank under the threshold → stop tracking
      any = true;
    }
  }
  if (!any) return;
  writeBaseline({ generated: new Date().toISOString().slice(0, 10), threshold, functions: nextFns });
  process.stdout.write(
    `\nFunction budget gate: ratcheted baseline (banked function shrink). ` +
      `Updated ${BASELINE} — post-merge/main writer only, do NOT commit this from a PR (#3131/#3400).\n`,
  );
}

function main() {
  const args = new Set(process.argv.slice(2));
  const mode = args.has("--update")
    ? "update"
    : args.has("--update-on-decrease")
      ? "update-on-decrease"
      : args.has("--json")
        ? "json"
        : "gate";
  const auditAll = args.has("--all");

  if (mode === "json") {
    process.stdout.write(JSON.stringify(measure(), null, 2) + "\n");
    return;
  }

  if (mode === "update" || (mode === "update-on-decrease" && loadBaseline()?.threshold !== THRESHOLD)) {
    const prev = loadBaseline();
    const next = seedBaseline(measure(), mode === "update-on-decrease" ? prev : undefined);
    if (
      prev &&
      prev.threshold === next.threshold &&
      JSON.stringify(prev.functions) === JSON.stringify(next.functions)
    ) {
      process.stdout.write(`Baseline ${BASELINE} already current (only the date would change) — not rewritten.\n`);
      return;
    }
    writeBaseline(next);
    process.stdout.write(`Reseeded ${BASELINE}: ${Object.keys(next.functions).length} functions > ${THRESHOLD} LOC.\n`);
    return;
  }

  // Change-scoped path only reads changed files; the whole-tree measure is only
  // needed for --all / legacy fallback.
  if (!auditAll) {
    const { base, how } = resolveChangeBase(REPO_ROOT);
    if (base && gateScoped(base, how, mode)) return;
  }
  gateLegacy(measure(), mode, auditAll);
}

// Run only as a CLI; the pure measurement + classifier are imported by the unit
// test (which must not trigger a gate run on import).
const invokedAsScript = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedAsScript) main();
