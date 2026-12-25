// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Why the failures of a host-free test262 run fail, counted by cause: the report's `root_cause_map`.
import { existsSync, readFileSync } from "node:fs";

import { createCounts } from "./test262-counts.mjs";
import { irRootCause } from "./test262-ir-root-causes.ts";
import { legacyRootCause } from "./test262-legacy-root-causes.mjs";

const emptyBucket = ({ id, issues = [], label }) => ({
  id,
  issues,
  label,
  count: 0,
  statuses: createCounts(),
  error_categories: {},
  // (#2871 follow-up) Failures of this bucket by edition, such as { ES5: 12 }; empty without an edition index.
  by_edition: {},
  sample_files: [],
  sample_signatures: [],
});

/**
 * (#2871 follow-up) The per-file edition index as a Map of "language/…/x.js" → "ES5". Without the file: a warning and
 * null, and the report has no edition breakdown.
 */
export function loadFileEditions(path) {
  if (!path || !existsSync(path)) {
    console.warn(`No per-file edition index at ${path || "(unset)"} — standalone buckets get no edition breakdown.`);
    return null;
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    if (!raw || !Array.isArray(raw.editions) || !raw.files) return null;
    const map = new Map();
    for (const [file, idx] of Object.entries(raw.files)) {
      const label = raw.editions[idx];
      if (label) map.set(file, label);
    }
    return map;
  } catch (err) {
    console.warn(`Could not read per-file edition index at ${path}: ${err.message}`);
    return null;
  }
}

function addSample(samples, value, limit = 5) {
  if (!value || samples.includes(value) || samples.length >= limit) return;
  samples.push(value);
}

function countFailure(target, record, fileEditions) {
  target.count++;
  target.statuses.total++;
  target.statuses[record.status] = (target.statuses[record.status] ?? 0) + 1;
  if (record.error_category) {
    target.error_categories[record.error_category] = (target.error_categories[record.error_category] ?? 0) + 1;
  }
  if (fileEditions) {
    const edition = fileEditions.get(String(record.file || "").replace(/^test\//, ""));
    if (edition) target.by_edition[edition] = (target.by_edition[edition] ?? 0) + 1;
  }
  addSample(target.sample_files, record.file);
  addSample(target.sample_signatures, record.error_signature ?? record.error);
}

/** The causes as lines for the job log, which is all that many readers of a run can open. */
export const rootCauseLines = ({ buckets }) =>
  buckets.map(({ count, label, by_edition, sample_files }) => {
    const editions = Object.entries(by_edition).map(([edition, failures]) => `${edition} ${failures}`);
    return [`${String(count).padStart(6)}  ${label}`, editions.join(", "), sample_files[0]].filter(Boolean).join(" | ");
  });

/**
 * The failures of a run by cause, the most frequent first. A row of the IR path names its own cause (#9509); one of the
 * direct path goes into the first curated bucket that matches, or stays unclassified.
 *
 * @param {readonly any[]} records the rows that neither pass nor were skipped
 * @param {{ target: string, compilerPath?: string, maxUnclassified?: number, fileEditions: Map<string, string> | null }} run
 */
export function buildRootCauseMap(records, { target, compilerPath, maxUnclassified, fileEditions }) {
  const causeOf = compilerPath === "ir" ? irRootCause : legacyRootCause;
  const buckets = new Map();
  const unclassified = emptyBucket({ id: "unclassified", label: "Unclassified standalone failures" });
  for (const record of records) {
    const cause = causeOf(record);
    if (cause && !buckets.has(cause.id)) buckets.set(cause.id, emptyBucket(cause));
    countFailure(cause ? buckets.get(cause.id) : unclassified, record, fileEditions);
  }
  return {
    target,
    total_non_pass_non_skip: records.length,
    classified: records.length - unclassified.count,
    unclassified_threshold: maxUnclassified ?? null,
    // Whether `by_edition` can be trusted: an empty one means "none in that edition" only if the index was read.
    has_edition_breakdown: fileEditions !== null,
    buckets: [...buckets.values()].sort((a, b) => b.count - a.count),
    unclassified,
  };
}
