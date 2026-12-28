#!/usr/bin/env node --experimental-strip-types
/**
 * The merge queue measures every numbered ES edition on the IR path.
 *
 * Compare each test with the nearest earlier IR measurement on the same lineage.
 * The daily full run adds the tests outside any edition. The website still
 * reports the selected edition separately.
 *
 * Editions are classified by `classifyTest262File`, the edition ratchet's own
 * classifier, so "ES5" means the same set of files in both places.
 *
 *   paths   --test262 <root> --out <file> [--editions <scope>]   write the scope's file list
 *   fetch-baseline --from <sha> --meta <scope.json> --dest <dir>
 *           [--artifact <name>]   download the nearest COMPARABLE earlier measurement
 *   report  --results <jsonl> --meta <scope.json> --test262 <root> [--editions <scope>]
 *           [--baseline-dir <dir>] [--prs <json>] [--watch-out <json>] --summary <md> --json <out>
 *   meta    --scope edition|full [--editions <scope>] --source-sha <sha> --test262-sha <sha>
 *           [--compiler-path <path> --target <target>] --out <scope.json>
 *           record what a measurement is (#7537)
 *   candidates --report <json> --watched <out> --other <out>   rows the re-check runs (#7537)
 *   override --results <jsonl> [--recheck <jsonl>] [--recheck-watched <jsonl>]   re-checked rows replace shard rows (#7537)
 *
 * #7537: a pass -> compile_timeout is listed and watched, not gated, until it
 * repeats (scripts/lib/test262-timeout-watch.mjs).
 *
 *   add-gated --results <jsonl> --meta <scope.json> --gated-dir <dir> --test262 <root>
 *           add the queue's rows of the same commit to a `rest` run, which makes it a full one (#9061)
 *
 * Scopes (#8864):
 *   current     the edition the site shows fresh
 *   gated       every numbered edition (`gatedThrough: "all"`)
 *   rest        everything the runner discovers that is not gated (#9061)
 *   protected   every other test that ever passed, measured after the merge
 *               (TEST262_EVERGREEN_FILE, written by scripts/test262-evergreen.ts)
 *
 * Exit codes: 0 ok (including "no baseline") · 2 usage · 3 REGRESSION FOUND
 * (the JSON report is written first) · anything else (1 = an uncaught throw)
 * is a crash: the workflow treats it as infrastructure, never as a regression.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { ALL_TEST_CATEGORIES, findCategoryTestFiles } from "../tests/test262-categories.ts";
import { classifyTest262File, editionStringToYear } from "./generate-editions.ts";
import { ghWithRetry } from "./lib/gh-api-retry.mjs";
import { collect, EVERGREEN_FILE, readEvergreen } from "./test262-evergreen.ts";
import { preparedSelfCheckSummary } from "./test262-prepared-self-checks.mjs";
import {
  type NonPassReasons,
  buildNonPassReasons,
  propertyHelperReader,
  renderNonPassReasons,
} from "./lib/test262-nonpass-reasons.ts";
import { REGRESSION_ANNOTATION_TITLE, errorAnnotation } from "./lib/regression-annotation.mjs";
import {
  type Outcome,
  type WatchEntry,
  EVER_GREEN_RULE_SHA,
  RECHECK_COMPILE_TIMEOUT_MS,
  RECHECK_MAX_ROWS,
  classifyRow,
  nextWatch,
  readWatch,
} from "./lib/test262-timeout-watch.mjs";

/** `report` exit code for "a test of the edition regressed" — distinct from a crash (1). */
export const REGRESSION_EXIT_CODE = 3;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CURRENT_EDITION_CONFIG = join(ROOT, "scripts", "test262-current-edition.json");
const RECLASSIFIED_CONFIG = join(ROOT, "scripts", "test262-edition-reclassified.json");

/** Artifact names of the two IR measurement scopes; consumers tell them apart by name. */
const EDITION_ARTIFACT = "test262-ir-standalone-edition-measurement";
const FULL_ARTIFACT = "test262-ir-standalone-measurement";
/** First-parent commits searched for an earlier measurement before reporting "no baseline". */
const MAX_BASELINE_DISTANCE = 25;

export interface CurrentEdition {
  edition: string;
  year: number;
  /** "all" includes the draft and any future edition the classifier returns. */
  gatedThrough: string;
  gatedYear: number;
  chunks: number;
}

export function readCurrentEdition(path = CURRENT_EDITION_CONFIG): CurrentEdition {
  const { edition, gatedThrough = "all", chunks } = JSON.parse(readFileSync(path, "utf-8"));
  const yearOf = (name: unknown): number => {
    const year = typeof name === "string" ? editionStringToYear(name) : undefined;
    // The classifier's negative sentinels belong to no numbered edition.
    if (year === undefined || year < 5) throw new Error(`${path}: "${name}" is not an ES edition`);
    return year;
  };
  const year = yearOf(edition);
  const gatedYear = gatedThrough === "all" ? Infinity : yearOf(gatedThrough);
  if (gatedYear < year) throw new Error(`${path}: gatedThrough ${gatedThrough} is earlier than ${edition}`);
  if (!Number.isInteger(chunks) || chunks < 1) throw new Error(`${path}: chunks must be a positive integer`);
  return { edition, year, gatedThrough, gatedYear, chunks };
}

/** The scope a command measures. */
export interface Scope {
  label: string;
  includes(file: string, year: number): boolean;
}

/**
 * Every test file of `scope` the runner discovers, as `test/...` paths: the key
 * TEST262_PATH_FILTER_FILE matches and every result row carries. It walks the
 * runner's own categories with the runner's own file rule
 * (tests/test262-categories.ts), so the list is exactly the set a complete
 * run of the scope registers — the merge step validates against it.
 */
export function scopePaths(test262Root: string, scope: Scope): string[] {
  const out = new Set<string>();
  for (const category of ALL_TEST_CATEGORIES) {
    for (const file of findCategoryTestFiles(category, test262Root)) {
      const rel = relative(test262Root, file).split("\\").join("/");
      if (scope.includes(rel, classifyTest262File(test262Root, rel))) out.add(rel);
    }
  }
  return [...out].sort();
}

export function editionScope(label: string, years: readonly number[]): Scope {
  return { label, includes: (_file, year) => years.includes(year) };
}

const isGated = (year: number, gatedYear: number): boolean => year >= 5 && year <= gatedYear;

/** What the merge queue measures; the classifier's sentinels (years below 5) are in no edition. */
export function gatedScope(label: string, gatedYear: number): Scope {
  return { label, includes: (_file, year) => isGated(year, gatedYear) };
}

/** What the merge queue does not measure: with a gated measurement of the same commit, the whole corpus (#9061). */
export function restScope(gatedYear: number): Scope {
  return { label: "tests outside the gated editions", includes: (_file, year) => !isGated(year, gatedYear) };
}

/** What the merge queue does not measure but must not lose. */
export function protectedScope(gatedYear: number, evergreen: ReadonlySet<string>): Scope {
  return {
    label: "ever-green tests outside the merge queue",
    includes: (file, year) => !isGated(year, gatedYear) && evergreen.has(file),
  };
}

/**
 * The ever-green rule as a baseline (#8864): every test that ever passed passes, so a row the earlier measurement
 * lacks, or no earlier measurement at all (the first run, an expired artifact), is still compared. An earlier
 * measurement's own verdicts win where it has them.
 */
export function everGreenRuleStatuses(evergreen: ReadonlySet<string>, measured: StatusMap = new Map()): StatusMap {
  return new Map([...[...evergreen].map((file): [string, string] => [file, "pass"]), ...measured]);
}

export function readScope(editions: string | undefined): Scope {
  if (editions === undefined || ["current", "gated", "rest", "protected"].includes(editions)) {
    const { edition, year, gatedYear } = readCurrentEdition();
    if (editions === "rest") return restScope(gatedYear);
    if (editions === "protected") return protectedScope(gatedYear, readEvergreen());
    return editions === "gated" ? gatedScope(edition, gatedYear) : editionScope(edition, [year]);
  }
  return usage(`--editions must be current, gated, rest or protected, not ${editions}`);
}

/**
 * Tests deliberately moved out of the current edition, each with a reason
 * (a reviewed file, so the escape hatch is visible in the diff that uses it).
 */
export function readReclassified(path = RECLASSIFIED_CONFIG): Set<string> {
  const { files } = JSON.parse(readFileSync(path, "utf-8"));
  if (!Array.isArray(files)) throw new Error(`${path}: "files" must be an array`);
  const out = new Set<string>();
  for (const entry of files) {
    if (typeof entry?.file !== "string" || typeof entry?.reason !== "string" || !entry.reason.trim())
      throw new Error(`${path}: every entry needs a file and a reason: ${JSON.stringify(entry)}`);
    out.add(entry.file);
  }
  return out;
}

/** What a measurement artifact says about itself (`scope.json`). */
export interface ScopeMeta {
  /** Named by the IR measurement only: the site (#7616) publishes an artifact that says so. */
  compilerPath?: string;
  target?: string;
  scope: "edition" | "full";
  edition?: string;
  /** The queue's range, either "all" or a historical upper bound. */
  gatedThrough?: string;
  sourceSha: string;
  test262Sha: string;
}

/** Why a measurement cannot serve as this run's baseline, or null when it can. */
function baselineMismatch(baseline: ScopeMeta, current: ScopeMeta): string | null {
  for (const key of ["compilerPath", "target"] as const)
    if (current[key] && baseline[key] !== current[key])
      return `it measured ${key} ${baseline[key]}, this run ${current[key]}`;
  // The site's selected edition can change independently of the queue.
  if (current.gatedThrough === "all" && baseline.gatedThrough) return null;
  if (baseline.scope === "edition" && baseline.edition !== current.edition)
    return `it measured ${baseline.edition}, this run measures ${current.edition}`;
  // A narrower baseline is fine (its editions stay gated); of a wider one, every extra row would read as lost.
  if (baseline.gatedThrough !== undefined && baseline.gatedThrough !== current.gatedThrough)
    return `it measured through ${baseline.gatedThrough}, this run through ${current.gatedThrough}`;
  return null;
}

export type StatusMap = Map<string, string>;

function readRows(path: string): unknown[] {
  return readFileSync(path, "utf-8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function statusesOf(rows: readonly unknown[]): StatusMap {
  const out: StatusMap = new Map();
  for (const row of rows as { file?: unknown; status?: unknown }[]) {
    if (typeof row.file === "string" && typeof row.status === "string") out.set(row.file, row.status);
  }
  return out;
}

/** Rows whose status comes from the re-check (`override` marks them). */
function recheckedOf(rows: readonly unknown[]): Set<string> {
  const out = new Set<string>();
  for (const row of rows as { file?: unknown; recheck?: unknown }[]) {
    if (typeof row.file === "string" && row.recheck === true) out.add(row.file);
  }
  return out;
}

export interface Counts {
  pass: number;
  fail: number;
  compile_error: number;
  other: number;
  total: number;
}

/** What a baseline-passing test that has no row in this run is reported as. */
export const MISSING_STATUS = "missing";

export interface EditionDiff {
  /**
   * pass -> not-pass, the gated set. A first pass -> compile_timeout is not in
   * it (#7537, owner 2026-11-27): see `timeouts`. `now` is MISSING_STATUS for a
   * test this run did not report.
   */
  regressions: { file: string; now: string }[];
  /** First pass -> compile_timeout: listed and watched, not gated. */
  timeouts: string[];
  /** Watched rows that timed out again and still await their raised-timeout re-check. */
  recheck: string[];
  /** Re-checked rows that passed: the shard run's verdict was a flake. */
  flakes: string[];
  /** Watched rows that repeated: charged to the PRs where the timeout first appeared, never gated here. */
  confirmedRepeats: { file: string; now: string; origin: WatchEntry }[];
  /** Every compared row's outcome, which `nextWatch` turns into the next watch list. */
  outcomes: Map<string, Outcome>;
  improvements: string[];
  /** In the edition now, absent from the baseline (new test262 files, or a baseline that never ran them). */
  unbaselined: number;
  /** Passed in the baseline, absent now, and the test262 revision changed: not comparable, not gated. */
  notComparable: string[];
  /** Dropped from the edition on purpose (scripts/test262-edition-reclassified.json): listed, not gated. */
  reclassified: string[];
}

function countStatuses(run: StatusMap, paths: ReadonlySet<string>): Counts {
  const c: Counts = { pass: 0, fail: 0, compile_error: 0, other: 0, total: 0 };
  for (const [file, status] of run) {
    if (!paths.has(file)) continue;
    c.total++;
    if (status === "pass" || status === "fail" || status === "compile_error") c[status]++;
    else c.other++;
  }
  return c;
}

/**
 * Per-test diff restricted to the edition, so a full-corpus baseline serves as
 * well as an edition one. On the same test262 revision a baseline-passing test
 * with no row now is a regression: a run that silently drops tests must not
 * read as clean.
 *
 * `baselineCoversEdition` (the baseline measured this same edition) widens the
 * check to every baseline row, not just today's path list: a change that
 * narrows the classifier or the runner's categories shrinks today's list and
 * the expected set together, and only the baseline still remembers the tests
 * that fell out.
 */
export function compareEditionRuns(
  run: StatusMap,
  baseline: StatusMap,
  paths: ReadonlySet<string>,
  {
    sameTest262Revision,
    baselineCoversEdition,
    reclassified = new Set<string>(),
    watch = new Map<string, WatchEntry>(),
    rechecked = new Set<string>(),
  }: {
    sameTest262Revision: boolean;
    baselineCoversEdition: boolean;
    reclassified?: ReadonlySet<string>;
    watch?: ReadonlyMap<string, WatchEntry>;
    rechecked?: ReadonlySet<string>;
  },
): EditionDiff {
  const diff: EditionDiff = {
    regressions: [],
    timeouts: [],
    recheck: [],
    flakes: [],
    confirmedRepeats: [],
    outcomes: new Map(),
    improvements: [],
    unbaselined: 0,
    notComparable: [],
    reclassified: [],
  };
  const files = baselineCoversEdition ? new Set([...paths, ...baseline.keys()]) : paths;
  for (const file of files) {
    const now = run.get(file);
    const watched = watch.has(file);
    // A watched row keeps its pre-timeout `pass` for one more measurement.
    const was = watched ? "pass" : baseline.get(file);
    if (now === undefined) {
      if (was !== "pass") continue;
      if (reclassified.has(file)) diff.reclassified.push(file);
      else if (sameTest262Revision) diff.regressions.push({ file, now: MISSING_STATUS });
      else diff.notComparable.push(file);
      continue;
    }
    if (was === undefined) {
      diff.unbaselined++;
      continue;
    }
    const outcome = classifyRow(was, watched, now, rechecked.has(file));
    diff.outcomes.set(file, outcome);
    if (outcome === "regression") diff.regressions.push({ file, now });
    else if (outcome === "listed") diff.timeouts.push(file);
    else if (outcome === "recheck") diff.recheck.push(file);
    else if (outcome === "flake") diff.flakes.push(file);
    else if (outcome === "confirmedRepeat") diff.confirmedRepeats.push({ file, now, origin: watch.get(file)! });
    else if (outcome === "improvement") diff.improvements.push(file);
  }
  return diff;
}

export interface ArtifactRef {
  id: number;
  name: string;
  runId: number;
  sha: string;
  createdAt: string;
}

/**
 * Every measurement on `lineage`, EDITION measurements first, each group
 * nearest first (first-parent order) and, within one commit, newest first so
 * a re-run supersedes. The caller takes the first one that turns out
 * comparable.
 *
 * Edition before full: only an edition baseline lets `compareEditionRuns`
 * catch tests a narrowed classifier dropped. The daily full run lands on a
 * main commit AFTER that commit's own edition measurement, so newest-first
 * alone would hand the next queue group the full one, the narrowing would
 * pass, and the group's own edition artifact would then lack the dropped
 * tests for good. A full measurement is used only when no edition one is in
 * the window (the first run after #7551, or after an edition switch).
 */
export function baselineCandidates(
  lineage: readonly string[],
  artifacts: readonly ArtifactRef[],
  names: readonly string[] = [EDITION_ARTIFACT, FULL_ARTIFACT],
): { artifact: ArtifactRef; distance: number }[] {
  const ranked = (name: string) =>
    lineage.flatMap((sha, distance) =>
      artifacts
        .filter((a) => a.sha === sha && a.name === name)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((artifact) => ({ artifact, distance })),
    );
  return names.flatMap(ranked);
}

export interface Report {
  edition: string;
  gatedThrough?: string;
  sourceSha: string;
  counts: Counts;
  baseline: {
    sha: string;
    runId?: number;
    distance?: number;
    /** Present only when the baseline ran a different test262 revision. */
    test262Changed?: { from: string; to: string };
  } | null;
  /** Set exactly when `baseline` is null: why nothing was compared. */
  noBaselineReason?: string;
  diff?: EditionDiff;
  /** #7537: the watch list the next measurement reads (`timeout-watch.json`). */
  timeoutWatch: WatchEntry[];
  /** #8864, protected scope only: ever-green tests that do not pass now, new losses and old ones. */
  lostEvergreen?: { file: string; now: string }[];
  /** Queue rows compared against main's pass history instead of the earlier artifact. */
  historyRows?: number;
  /** #7568: why the edition's rows do not pass; absent when building it failed. */
  nonPassReasons?: NonPassReasons;
}

const LIST_LIMIT = 200;

/** What the report covers, for its readers. */
function reportTitle(r: Report): string {
  if (r.gatedThrough === "all") return "all numbered ES editions";
  return r.gatedThrough && r.gatedThrough !== r.edition ? `${r.edition} through ${r.gatedThrough}` : r.edition;
}

export function renderSummary(r: Report): string {
  const c = r.counts;
  const lines = [
    `## test262 — ${reportTitle(r)} (#7551, #7537)`,
    "",
    `Commit \`${r.sourceSha}\`. This is the edition scope only, not the full corpus (that runs daily).`,
    "",
    "| pass | fail | compile_error | other | total |",
    "|---:|---:|---:|---:|---:|",
    `| ${c.pass} | ${c.fail} | ${c.compile_error} | ${c.other} | ${c.total} |`,
    "",
  ];
  const list = (title: string, items: string[]) => {
    lines.push(`### ${title}: ${items.length}`, "");
    for (const item of items.slice(0, LIST_LIMIT)) lines.push(`- ${item}`);
    if (items.length > LIST_LIMIT) lines.push(`- … and ${items.length - LIST_LIMIT} more (see the JSON report)`);
    lines.push("");
  };
  const code = (file: string) => `\`${file}\``;
  const changed = (rows: { file: string; now: string }[]) => rows.map((x) => `${code(x.file)} → ${x.now}`);
  if (r.lostEvergreen) list("Passed once, do not pass now (old losses included)", changed(r.lostEvergreen));
  if (!r.baseline || !r.diff) {
    lines.push(`**No baseline — not compared.** ${r.noBaselineReason}`, "");
    lines.push("Regressions cannot be ruled out for this run; the next run compares against this one.");
    return lines.join("\n") + "\n";
  }
  const b = r.baseline;
  const distance = b.distance === undefined ? "" : `, ${b.distance} first-parent commit(s) back`;
  if (b.sha === EVER_GREEN_RULE_SHA)
    lines.push("No earlier measurement: compared with the ever-green rule (every test that ever passed still passes).");
  else lines.push(`Compared with the measurement of \`${b.sha}\`${b.runId ? ` (run ${b.runId})` : ""}${distance}.`);
  if (r.historyRows) lines.push(`Pass history from main supplied ${r.historyRows} missing baseline rows.`);
  if (b.test262Changed)
    lines.push(`test262 revision changed: \`${b.test262Changed.from}\` → \`${b.test262Changed.to}\`.`);
  lines.push("");
  const d = r.diff;
  list("Regressions (pass → not pass)", changed(d.regressions));
  list("Improvements (not pass → pass)", d.improvements.map(code));
  if (d.timeouts.length > 0) list("Not gated: first pass → compile_timeout, now watched (#7537)", d.timeouts.map(code));
  if (d.recheck.length > 0) list("Watched rows that timed out again: awaiting re-check", d.recheck.map(code));
  if (d.flakes.length > 0) list("Not gated: failed in the shard run, passed on re-check", d.flakes.map(code));
  if (d.confirmedRepeats.length > 0)
    list(
      "Confirmed repeated timeouts: alarmed against the PRs where they first appeared, not gated",
      d.confirmedRepeats.map(
        (x) =>
          `${code(x.file)} → ${x.now} (first at \`${x.origin.firstSeenSha}\`, ${x.origin.prs.map((n) => `#${n}`).join(", ") || "PR unknown"})`,
      ),
    );
  if (d.notComparable.length > 0)
    list("Not comparable (test262 revision changed): passed before, no row now", d.notComparable.map(code));
  if (d.reclassified.length > 0)
    list(
      "Not gated: deliberately reclassified out of the edition (test262-edition-reclassified.json)",
      d.reclassified.map(code),
    );
  if (d.unbaselined > 0) lines.push(`${d.unbaselined} test(s) of the edition have no row in the baseline.`, "");
  return lines.join("\n") + "\n";
}

/** Tests that passed once and do not now, whenever they were lost. */
function lostEvergreen(run: StatusMap, evergreen: ReadonlySet<string>): Report["lostEvergreen"] {
  return [...evergreen]
    .map((file) => ({ file, now: run.get(file) ?? MISSING_STATUS }))
    .filter((row) => row.now !== "pass")
    .sort((a, b) => a.file.localeCompare(b.file));
}

/** Build the report; the caller decides the exit code from `diff.regressions`. */
export function buildReport(opts: {
  run: StatusMap;
  meta: ScopeMeta;
  paths: ReadonlySet<string>;
  baseline?: {
    statuses: StatusMap;
    meta: ScopeMeta;
    runId?: number;
    distance?: number;
    watch?: ReadonlyMap<string, WatchEntry>;
  };
  reclassified?: ReadonlySet<string>;
  rechecked?: ReadonlySet<string>;
  /** The scope's tests that ever passed: those that do not now are listed (#8864). */
  evergreen?: ReadonlySet<string>;
  /** The PRs this measurement covers: the origin of a timeout first seen here. */
  prs?: number[];
}): Report {
  const base: Report = {
    edition: opts.meta.edition ?? "",
    gatedThrough: opts.meta.gatedThrough,
    sourceSha: opts.meta.sourceSha,
    counts: countStatuses(opts.run, opts.paths),
    baseline: null,
    timeoutWatch: [],
    ...(opts.evergreen ? { lostEvergreen: lostEvergreen(opts.run, opts.evergreen) } : {}),
  };
  if (!opts.baseline) {
    return {
      ...base,
      noBaselineReason:
        `No comparable earlier measurement within ${MAX_BASELINE_DISTANCE} first-parent commits ` +
        "(the download step logs each one it skipped, and why).",
    };
  }
  const mismatch = baselineMismatch(opts.baseline.meta, opts.meta);
  if (mismatch) return { ...base, noBaselineReason: `The nearest earlier measurement is not comparable: ${mismatch}.` };
  const from = opts.baseline.meta.test262Sha;
  const to = opts.meta.test262Sha;
  const watch = opts.baseline.watch ?? new Map<string, WatchEntry>();
  const diff = compareEditionRuns(opts.run, opts.baseline.statuses, opts.paths, {
    sameTest262Revision: from === to,
    baselineCoversEdition: opts.baseline.meta.scope === "edition",
    reclassified: opts.reclassified,
    watch,
    rechecked: opts.rechecked,
  });
  return {
    ...base,
    baseline: {
      sha: opts.baseline.meta.sourceSha,
      runId: opts.baseline.runId,
      distance: opts.baseline.distance,
      ...(from === to ? {} : { test262Changed: { from, to } }),
    },
    diff,
    timeoutWatch: nextWatch(watch, diff.outcomes, { sha: opts.meta.sourceSha, prs: opts.prs ?? [] }),
  };
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function required(args: string[], name: string): string {
  const v = arg(args, name);
  if (!v) usage(`missing ${name}`);
  return v;
}

function usage(msg: string): never {
  console.error(`test262-edition-scope: ${msg}`);
  process.exit(2);
}

function cmdPaths(args: string[]): void {
  const editions = arg(args, "--editions") ?? "current";
  const scope = readScope(editions);
  const paths = scopePaths(required(args, "--test262"), scope);
  if (paths.length === 0) usage(`no ${scope.label} files under ${arg(args, "--test262")} — is test262 checked out?`);
  writeFileSync(required(args, "--out"), paths.join("\n") + "\n");
  console.log(`${editions} scope: ${paths.length} test files`);
}

const gh = (...args: string[]): string => ghWithRetry(args);

/** The named artifacts' unexpired copies, every page (an expired one cannot be downloaded). */
function listArtifacts(repo: string, names: readonly string[]): ArtifactRef[] {
  const out: ArtifactRef[] = [];
  for (const name of names) {
    for (let page = 1; ; page++) {
      const { artifacts = [] } = JSON.parse(
        gh("api", `repos/${repo}/actions/artifacts?name=${name}&per_page=100&page=${page}`),
      );
      for (const a of artifacts) {
        if (a.expired || !a.workflow_run?.head_sha) continue;
        out.push({ id: a.id, name, runId: a.workflow_run.id, sha: a.workflow_run.head_sha, createdAt: a.created_at });
      }
      if (artifacts.length < 100) break;
    }
  }
  return out;
}

/** Downloads tried before giving up: each candidate is a full artifact. */
const MAX_BASELINE_DOWNLOADS = 5;

/** Why a downloaded measurement cannot serve as the baseline, or null when it can. */
export function candidateRejection(dir: string, current: ScopeMeta): string | null {
  if (!existsSync(join(dir, "results.jsonl"))) return "it has no results.jsonl";
  // Measurements from before #7551 do not record their test262 revision.
  if (!existsSync(join(dir, "scope.json"))) return "it predates scope.json, so its comparability is unknown";
  return baselineMismatch(JSON.parse(readFileSync(join(dir, "scope.json"), "utf-8")), current);
}

// A pre-switch edition run still knows about ES5 and ES2015. The protected
// lane remembers later passes. Read that list once during the transition,
// or to recover from expired artifacts, before either pass of the verdict.
function needsPassHistory(current: ScopeMeta, previous?: ScopeMeta): boolean {
  return current.gatedThrough === "all" && previous?.scope !== "full" && previous?.gatedThrough !== "all";
}

function cmdFetchBaseline(args: string[]): void {
  const from = required(args, "--from");
  const dest = required(args, "--dest");
  const current: ScopeMeta = JSON.parse(readFileSync(required(args, "--meta"), "utf-8"));
  const repo = process.env.GITHUB_REPOSITORY ?? usage("GITHUB_REPOSITORY is not set");
  const artifact = arg(args, "--artifact");
  const names = artifact ? [artifact] : [EDITION_ARTIFACT, FULL_ARTIFACT];
  const lineage = execFileSync(
    "git",
    ["rev-list", "--first-parent", `--max-count=${MAX_BASELINE_DISTANCE + 1}`, from],
    { encoding: "utf-8" },
  )
    .split("\n")
    .filter(Boolean);
  const candidates = baselineCandidates(lineage, listArtifacts(repo, names), names).slice(0, MAX_BASELINE_DOWNLOADS);
  let previous: ScopeMeta | undefined;
  for (const { artifact, distance } of candidates) {
    rmSync(dest, { recursive: true, force: true });
    gh("run", "download", String(artifact.runId), "--repo", repo, "--name", artifact.name, "--dir", dest);
    const rejection = candidateRejection(dest, current);
    if (rejection) {
      console.log(`skipped ${artifact.name} of ${artifact.sha} (run ${artifact.runId}): ${rejection}`);
      continue;
    }
    previous = JSON.parse(readFileSync(join(dest, "scope.json"), "utf-8"));
    writeFileSync(join(dest, "baseline-ref.json"), JSON.stringify({ ...artifact, distance }) + "\n");
    console.log(`baseline: ${artifact.name} of ${artifact.sha} (run ${artifact.runId}, distance ${distance})`);
    break;
  }
  if (!previous) {
    rmSync(dest, { recursive: true, force: true });
    console.log(`no comparable measurement among ${candidates.length} candidate(s) from ${from}`);
  }
  if (needsPassHistory(current, previous)) {
    const history = collect(repo, ghWithRetry);
    if (!history.files.length) throw new Error("Cannot seed the all-edition comparison without previous passing tests");
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, EVERGREEN_FILE), JSON.stringify(history) + "\n");
  }
}

function readJsonIfPresent(path: string): unknown {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : undefined;
}

function cmdReport(args: string[]): void {
  const meta: ScopeMeta = JSON.parse(readFileSync(required(args, "--meta"), "utf-8"));
  const test262 = required(args, "--test262");
  const editions = arg(args, "--editions");
  if (editions === "gated" && (meta.scope !== "edition" || meta.gatedThrough !== readCurrentEdition().gatedThrough))
    throw new Error("The measurement metadata does not match the queue's configured scope");
  const paths = new Set(scopePaths(test262, readScope(editions)));
  const dir = arg(args, "--baseline-dir");
  let baseline: Parameters<typeof buildReport>[0]["baseline"];
  if (dir && existsSync(join(dir, "results.jsonl")) && existsSync(join(dir, "scope.json"))) {
    const ref = (readJsonIfPresent(join(dir, "baseline-ref.json")) ?? {}) as { runId?: number; distance?: number };
    baseline = {
      statuses: statusesOf(readRows(join(dir, "results.jsonl"))),
      meta: JSON.parse(readFileSync(join(dir, "scope.json"), "utf-8")),
      runId: ref.runId,
      distance: ref.distance,
      watch: readWatch(readJsonIfPresent(join(dir, "timeout-watch.json"))),
    };
  }
  let evergreen: Set<string> | undefined;
  let historyRows = 0;
  const protectedRun = editions === "protected";
  const seed = needsPassHistory(meta, baseline?.meta);
  if (protectedRun || seed) {
    const everPassed = readEvergreen(protectedRun ? undefined : join(required(args, "--baseline-dir"), EVERGREEN_FILE));
    evergreen = new Set([...paths].filter((file) => everPassed.has(file)));
    if (!evergreen.size) throw new Error("No previously passing file in the measured scope");
    // On the first protected run after widening, the old artifact contains
    // files the queue now checks. Only those files may leave without a loss.
    if (protectedRun && baseline && [...baseline.statuses.keys()].some((file) => !paths.has(file))) {
      for (const file of scopePaths(test262, readScope("gated"))) baseline.statuses.delete(file);
    }
    const rule = everGreenRuleStatuses(evergreen, baseline?.statuses);
    if (seed) historyRows = rule.size - (baseline?.statuses.size ?? 0);
    baseline = baseline
      ? { ...baseline, statuses: rule }
      : { statuses: rule, meta: { ...meta, sourceSha: EVER_GREEN_RULE_SHA } };
  }
  const rows = readRows(required(args, "--results"));
  const prsPath = arg(args, "--prs");
  const report = buildReport({
    run: statusesOf(rows),
    meta,
    paths,
    baseline,
    reclassified: readReclassified(),
    rechecked: recheckedOf(rows),
    evergreen: protectedRun ? evergreen : undefined,
    prs: prsPath ? (JSON.parse(readFileSync(prsPath, "utf-8")) as number[]) : [],
  });
  if (meta.gatedThrough === "all") {
    if (historyRows) report.historyRows = historyRows;
    if (!report.diff) throw new Error(report.noBaselineReason);
    // At the switch, every numbered file of the unchanged pin has passed
    // on main. A stale list must not quietly leave later editions unchecked.
    if (seed && !report.baseline?.test262Changed && report.diff.unbaselined)
      throw new Error(`Incomplete pass history for ${report.diff.unbaselined} gated tests`);
  }
  const watchOut = arg(args, "--watch-out");
  // `alarmed`: the confirmed repeats this measurement charged to their origin; they leave the watch list.
  if (watchOut)
    writeFileSync(
      watchOut,
      JSON.stringify({ watch: report.timeoutWatch, alarmed: report.diff?.confirmedRepeats ?? [] }, null, 2) + "\n",
    );
  let summary = renderSummary(report);
  if (rows.some((row) => (row as { compilerPath?: string }).compilerPath === "ir"))
    summary += "\n" + preparedSelfCheckSummary(rows) + "\n";
  // Informational only: building it must never change the verdict or the exit code.
  try {
    report.nonPassReasons = buildNonPassReasons(rows, paths, propertyHelperReader(test262));
    summary += "\n" + renderNonPassReasons(report.nonPassReasons).join("\n");
  } catch (err) {
    console.log(`non-pass reasons section skipped: ${err instanceof Error ? err.message : String(err)}`);
  }
  writeFileSync(required(args, "--summary"), summary);
  // `outcomes` is a working map, not part of the published report.
  const published = report.diff ? { ...report, diff: { ...report.diff, outcomes: undefined } } : report;
  writeFileSync(required(args, "--json"), JSON.stringify(published, null, 2) + "\n");
  console.log(summary);
  if ((report.diff?.regressions.length ?? 0) > 0) {
    console.log(regressionAnnotation(report));
    process.exit(REGRESSION_EXIT_CODE);
  }
}

const ANNOTATION_LIST_LIMIT = 50;

/**
 * One error annotation naming the regressed tests. GitHub keeps at most 10
 * annotations per step, so a single one carries the whole list.
 */
export function regressionAnnotation(r: Report): string {
  const regressions = r.diff?.regressions ?? [];
  const lines = [
    `${regressions.length} ${reportTitle(r)} test(s) went pass -> not pass on the IR path (baseline ${r.baseline?.sha ?? "none"}):`,
    ...regressions.slice(0, ANNOTATION_LIST_LIMIT).map((x) => `${x.file} -> ${x.now}`),
    ...(regressions.length > ANNOTATION_LIST_LIMIT
      ? [`... and ${regressions.length - ANNOTATION_LIST_LIMIT} more (see the job summary)`]
      : []),
  ];
  return errorAnnotation(REGRESSION_ANNOTATION_TITLE, lines.join("\n"));
}

/**
 * #7537: the rows the re-check runs, from a report: watched rows that timed out
 * again (run under the raised compile timeout) and every other regression
 * still present in the run (a row the run dropped cannot be re-checked).
 * Above `max` rows nothing is re-checked: that many is a real break, and a
 * serial re-check of it would hold the merge-queue head for hours.
 */
export function recheckCandidates(
  r: Pick<Report, "diff">,
  max = RECHECK_MAX_ROWS,
): { watched: string[]; other: string[]; overLimit?: number } {
  const watched = r.diff?.recheck ?? [];
  const other = (r.diff?.regressions ?? []).filter((x) => x.now !== MISSING_STATUS).map((x) => x.file);
  const total = watched.length + other.length;
  return total > max ? { watched: [], other: [], overLimit: total } : { watched, other };
}

function cmdCandidates(args: string[]): void {
  const report = JSON.parse(readFileSync(required(args, "--report"), "utf-8")) as Report;
  const { watched, other, overLimit } = recheckCandidates(report);
  writeFileSync(required(args, "--watched"), watched.map((f) => f + "\n").join(""));
  writeFileSync(required(args, "--other"), other.map((f) => f + "\n").join(""));
  if (overLimit !== undefined)
    console.log(`re-check skipped: ${overLimit} candidates exceed ${RECHECK_MAX_ROWS}; the verdict stands as measured`);
  else console.log(`re-check candidates: ${watched.length} watched timeout(s), ${other.length} other regression(s)`);
}

/**
 * #7537: each re-checked row replaces the shard's row for the same file, marked
 * so every later reader (report, ratchet, promotion) knows its verdict came
 * from the single-worker re-check and under which compile timeout.
 */
export function overrideRows(shardRows: readonly unknown[], recheckRows: readonly unknown[]): unknown[] {
  const byFile = new Map<string, Record<string, unknown>>();
  for (const row of recheckRows as Record<string, unknown>[]) {
    if (typeof row.file === "string") byFile.set(row.file, { ...row, recheck: true });
  }
  return (shardRows as Record<string, unknown>[]).map((row) =>
    typeof row.file === "string" && byFile.has(row.file) ? byFile.get(row.file)! : row,
  );
}

function cmdOverride(args: string[]): void {
  const results = required(args, "--results");
  // Promotion keeps these marks: a promoted row measured by the single-worker
  // re-check, and under which compile timeout, stays identifiable.
  const marked = (flag: string, marks: Record<string, number>) =>
    args.flatMap((a, i) => (args[i - 1] === flag ? readRows(a).map((r) => ({ ...(r as object), ...marks })) : []));
  const recheck = [
    ...marked("--recheck", { recheck_pool: 1 }),
    ...marked("--recheck-watched", { recheck_pool: 1, recheck_compile_timeout_ms: RECHECK_COMPILE_TIMEOUT_MS }),
  ];
  const rows = overrideRows(readRows(results), recheck);
  writeFileSync(results, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  console.log(`override: ${recheck.length} re-checked row(s) replaced in ${results}`);
}

/**
 * #9061: the rows of a full run that measured only `rest`, completed with the queue's measurement of the same
 * commit. Throws when the two are not halves of one corpus.
 */
export function addGatedRows(
  rest: { rows: readonly unknown[]; meta: ScopeMeta },
  gated: { rows: readonly unknown[]; meta: ScopeMeta; paths: ReadonlySet<string> },
): unknown[] {
  for (const key of ["sourceSha", "test262Sha", "compilerPath", "target"] as const)
    if (gated.meta[key] !== rest.meta[key])
      throw new Error(`the queue's measurement has ${key} ${gated.meta[key]}, this run ${rest.meta[key]}`);
  const measured = statusesOf(gated.rows);
  const missing = [...gated.paths].filter((file) => !measured.has(file));
  const foreign = [...measured.keys()].filter((file) => !gated.paths.has(file));
  if (missing.length + foreign.length > 0 || measured.size !== gated.rows.length)
    throw new Error(
      `the queue's measurement is not the gated scope: ${missing.length} tests missing, ${foreign.length} foreign, ` +
        `${gated.rows.length} rows for ${measured.size} tests`,
    );
  return [...rest.rows, ...gated.rows];
}

function cmdAddGated(args: string[]): void {
  const results = required(args, "--results");
  const dir = required(args, "--gated-dir");
  const readMeta = (path: string): ScopeMeta => JSON.parse(readFileSync(path, "utf-8"));
  const gated = readRows(join(dir, "results.jsonl"));
  const rows = addGatedRows(
    { rows: readRows(results), meta: readMeta(required(args, "--meta")) },
    {
      rows: gated,
      meta: readMeta(join(dir, "scope.json")),
      paths: new Set(scopePaths(required(args, "--test262"), readScope("gated"))),
    },
  );
  writeFileSync(results, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  console.log(`added ${gated.length} rows of the merge queue's measurement: ${rows.length} rows`);
}

function cmdMeta(args: string[]): void {
  const scope = required(args, "--scope");
  if (scope !== "edition" && scope !== "full") usage(`--scope must be edition or full, not ${scope}`);
  const compilerPath = arg(args, "--compiler-path");
  const target = arg(args, "--target");
  const meta: ScopeMeta = {
    ...(compilerPath ? { compilerPath } : {}),
    ...(target ? { target } : {}),
    scope,
    // A full measurement has no edition; an edition one names the scope it measured.
    ...(scope === "edition" || arg(args, "--editions") ? { edition: readScope(arg(args, "--editions")).label } : {}),
    ...(arg(args, "--editions") === "gated" ? { gatedThrough: readCurrentEdition().gatedThrough } : {}),
    sourceSha: required(args, "--source-sha"),
    test262Sha: required(args, "--test262-sha"),
  };
  writeFileSync(required(args, "--out"), JSON.stringify(meta, null, 2) + "\n");
}

function main(): void {
  const [command, ...args] = process.argv.slice(2);
  if (command === "paths") cmdPaths(args);
  else if (command === "meta") cmdMeta(args);
  else if (command === "fetch-baseline") cmdFetchBaseline(args);
  else if (command === "report") cmdReport(args);
  else if (command === "candidates") cmdCandidates(args);
  else if (command === "override") cmdOverride(args);
  else if (command === "add-gated") cmdAddGated(args);
  else usage("usage: test262-edition-scope.ts paths|meta|fetch-baseline|report|candidates|override|add-gated …");
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] != null && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (invokedDirectly) main();
