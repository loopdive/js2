#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { npmPerfHistoryPoint } from "./lib/npm-compat-perf.mjs";

export const NPM_COMPAT_PROMOTION_ARTIFACTS = Object.freeze([
  "benchmarks/results/npm-compat.json",
  "benchmarks/results/npm-compat-perf.json",
  "benchmarks/results/npm-compat-history.json",
  "website/public/benchmarks/results/npm-compat.json",
  "website/public/benchmarks/results/npm-compat-perf.json",
  "website/public/benchmarks/results/npm-compat-history.json",
]);

const MIRROR_PAIRS = Object.freeze([
  ["benchmarks/results/npm-compat.json", "website/public/benchmarks/results/npm-compat.json"],
  ["benchmarks/results/npm-compat-perf.json", "website/public/benchmarks/results/npm-compat-perf.json"],
  ["benchmarks/results/npm-compat-history.json", "website/public/benchmarks/results/npm-compat-history.json"],
]);

const ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));

/**
 * What every refresh changes: the report. One that timed no package leaves the timings as they were (#8913), and so does
 * the second stage of a run whose first stage is on main already, with the history too (#9739).
 */
const REQUIRED_ARTIFACTS = MIRROR_PAIRS[0];

export function classifyNpmCompatChange(changedFiles) {
  const isArtifact = (path) => NPM_COMPAT_PROMOTION_ARTIFACTS.includes(path);
  const actual = changedFiles.filter(Boolean);
  const complete = REQUIRED_ARTIFACTS.every((path) => actual.includes(path));
  return {
    touchesArtifacts: actual.some(isArtifact),
    complete,
    promotionOnly: complete && actual.every(isArtifact),
  };
}

export function isNpmCompatPromotionOnly(changedFiles) {
  return classifyNpmCompatChange(changedFiles).promotionOnly;
}

function parseJson(path, contents) {
  try {
    return JSON.parse(contents);
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function requireIsoTimestamp(value, label) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must be an ISO timestamp`);
  }
}

/** (#9739) A refresh that measured no speed, such as react-dom's alone, is newer than the history, which has no run for it. */
function requireNoNewSpeed(report, newestRun) {
  if (Date.parse(newestRun.generatedAt) > Date.parse(report.generatedAt)) {
    throw new Error(`the report of ${report.generatedAt} is older than the newest history run`);
  }
  const measuredSince = report.packages.filter(
    ({ measuredAt }) => !(Date.parse(measuredAt) <= Date.parse(newestRun.generatedAt)),
  );
  const names = Object.keys(npmPerfHistoryPoint(measuredSince, report.generatedAt).packages);
  if (names.length > 0) throw new Error(`the history has no run for the speed of ${names.join(", ")}`);
}

export function validateNpmCompatPromotion(root = ROOT) {
  for (const [canonicalPath, publicPath] of MIRROR_PAIRS) {
    const canonical = readFileSync(resolve(root, canonicalPath));
    const published = readFileSync(resolve(root, publicPath));
    if (!canonical.equals(published)) {
      throw new Error(`${publicPath} is not byte-identical to ${canonicalPath}`);
    }
  }

  const reportPath = NPM_COMPAT_PROMOTION_ARTIFACTS[0];
  const perfPath = NPM_COMPAT_PROMOTION_ARTIFACTS[1];
  const historyPath = NPM_COMPAT_PROMOTION_ARTIFACTS[2];
  const report = parseJson(reportPath, readFileSync(resolve(root, reportPath), "utf8"));
  const perf = parseJson(perfPath, readFileSync(resolve(root, perfPath), "utf8"));
  const history = parseJson(historyPath, readFileSync(resolve(root, historyPath), "utf8"));

  requireIsoTimestamp(report.generatedAt, `${reportPath}.generatedAt`);
  if (!Array.isArray(report.packages) || report.packages.length < 20) {
    throw new Error(`${reportPath} must contain at least 20 packages`);
  }
  if (!report.packages.every((entry) => typeof entry?.name === "string" && entry.compile)) {
    throw new Error(`${reportPath} has package entries missing name/compile`);
  }

  if (!Array.isArray(perf) || perf.length === 0) {
    throw new Error(`${perfPath} must contain performance measurements`);
  }
  if (
    !perf.every(
      (entry) =>
        typeof entry?.name === "string" &&
        Number.isFinite(entry.wasmUs) &&
        entry.wasmUs >= 0 &&
        Number.isFinite(entry.jsUs) &&
        entry.jsUs >= 0,
    )
  ) {
    throw new Error(`${perfPath} has an invalid timing entry`);
  }

  if (history?.schemaVersion !== 1 || !Array.isArray(history.runs) || history.runs.length === 0) {
    throw new Error(`${historyPath} must contain schemaVersion 1 history runs`);
  }
  for (const [index, run] of history.runs.entries())
    requireIsoTimestamp(run?.generatedAt, `${historyPath}.runs[${index}].generatedAt`);
  const newestRun = history.runs.reduce((left, right) =>
    Date.parse(left.generatedAt) > Date.parse(right.generatedAt) ? left : right,
  );
  if (!/^[0-9a-f]{40}$/i.test(newestRun.sourceRevision ?? "")) {
    throw new Error(`${historyPath} newest run must carry a full sourceRevision`);
  }
  if (newestRun.generatedAt !== report.generatedAt) requireNoNewSpeed(report, newestRun);
  if (history.runs.filter((run) => run.generatedAt === newestRun.generatedAt).length !== 1) {
    throw new Error(`${historyPath} must contain exactly one run for ${newestRun.generatedAt}`);
  }

  return {
    generatedAt: report.generatedAt,
    packageCount: report.packages.length,
    perfCount: perf.length,
    sourceRevision: newestRun.sourceRevision,
  };
}

/**
 * The files HEAD changes against `base`, or against the tip of `queueBaseRef` when that is given.
 *
 * A merge group's first parent is the queue entry ahead of it, not the base branch, and a passing group also lands
 * every entry beneath it (#6763). Only the diff against the branch tip shows all of them.
 */
export function changedFilesFromGit({ base, queueBaseRef }, root = ROOT) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  if (queueBaseRef) git("fetch", "--no-tags", "--depth=1", "origin", queueBaseRef);
  return git("diff", "--name-only", "--diff-filter=ACMR", queueBaseRef ? "FETCH_HEAD" : base, "HEAD", "--")
    .split("\n")
    .filter(Boolean);
}

function parseArgs(argv) {
  const args = { base: "HEAD^", queueBaseRef: "", githubOutput: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--base") args.base = argv[++index] ?? "";
    else if (arg === "--queue-base-ref") args.queueBaseRef = argv[++index] ?? "";
    else if (arg === "--github-output") args.githubOutput = argv[++index] ?? "";
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!args.base) throw new Error("--base requires a revision");
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let changedFiles = [];
  try {
    changedFiles = changedFilesFromGit(args);
  } catch {
    // A missing parent/base must select the normal, conservative CI path.
    console.log(`Could not diff ${args.queueBaseRef || args.base}..HEAD; treating this as a normal change.`);
  }

  const classification = classifyNpmCompatChange(changedFiles);
  if (classification.touchesArtifacts && !classification.complete) {
    throw new Error("npm-compat artifact changes must include the report and its public copy");
  }

  if (classification.complete) {
    const summary = validateNpmCompatPromotion(ROOT);
    console.log(
      `Validated ${summary.packageCount} packages and ${summary.perfCount} performance rows from ${summary.sourceRevision} (${summary.generatedAt}).`,
    );
  }

  if (args.githubOutput) appendFileSync(args.githubOutput, `only=${classification.promotionOnly}\n`);
  console.log(`npm-compat artifact-only change: ${classification.promotionOnly}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
