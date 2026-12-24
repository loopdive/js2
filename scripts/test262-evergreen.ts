#!/usr/bin/env node --experimental-strip-types
/**
 * #8864 — the ever-green list: every test262 file that passed at least once in
 * a standalone IR measurement of main. A listed test stays in the protected
 * scope (`test262-edition-scope.ts --editions protected`) for good, so losing
 * one is seen after the merge that lost it, whatever its edition.
 *
 *   collect --out <evergreen.json>
 *       the list the newest protected measurement carries, plus the passes of
 *       every full measurement of main it has not read yet. With no earlier
 *       list (the first run, an expired artifact) it is rebuilt from every
 *       retained full measurement.
 *   add     --list <evergreen.json> --results <results.jsonl>
 *       add this measurement's own passes; the list is uploaded with it.
 *
 * The list travels in the measurement artifact, so nothing is committed.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ghWithRetry } from "./lib/gh-api-retry.mjs";

const PROTECTED_ARTIFACT = "test262-ir-standalone-protected-measurement";
const FULL_ARTIFACT = "test262-ir-standalone-measurement";
export const EVERGREEN_FILE = "evergreen.json";

export interface Evergreen {
  /** Runs whose full measurement is already folded in. */
  fullRuns: number[];
  files: string[];
}

export interface MainArtifact {
  id: number;
  runId: number;
  createdAt: string;
}

export function passedFiles(jsonl: string): string[] {
  return jsonl
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as { file: string; status: string })
    .filter((row) => row.status === "pass")
    .map((row) => row.file);
}

export function addPasses(list: Evergreen, passes: Iterable<string>, fullRun?: number): Evergreen {
  return {
    fullRuns: fullRun === undefined ? list.fullRuns : [...list.fullRuns, fullRun],
    files: [...new Set([...list.files, ...passes])].sort(),
  };
}

/** The list a report or a path selection runs against. */
export function readEvergreen(path = process.env.TEST262_EVERGREEN_FILE): Set<string> {
  if (!path) throw new Error("the protected scope needs TEST262_EVERGREEN_FILE");
  const { files } = JSON.parse(readFileSync(path, "utf8")) as Evergreen;
  if (!Array.isArray(files) || files.length === 0) throw new Error(`${path}: no ever-green tests`);
  return new Set(files);
}

type Gh = (args: string[]) => string;

/** The named artifact's retained copies measured on this repository's main, newest first. */
export function mainArtifacts(repo: string, name: string, gh: Gh): MainArtifact[] {
  const out: MainArtifact[] = [];
  for (let page = 1; ; page++) {
    const { artifacts } = JSON.parse(
      gh(["api", `repos/${repo}/actions/artifacts?name=${name}&per_page=100&page=${page}`]),
    );
    for (const a of artifacts) {
      const run = a.workflow_run;
      if (!a.expired && run?.head_branch === "main" && run.head_repository_id === run.repository_id)
        out.push({ id: a.id, runId: run.id, createdAt: a.created_at });
    }
    if (artifacts.length < 100) return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

export function collect(repo: string, gh: Gh, log: (line: string) => void = console.log): Evergreen {
  const read = (artifact: MainArtifact, name: string, file: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "evergreen-"));
    try {
      gh(["run", "download", String(artifact.runId), "--repo", repo, "--name", name, "--dir", dir]);
      return readFileSync(join(dir, file), "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const [previous] = mainArtifacts(repo, PROTECTED_ARTIFACT, gh);
  let list: Evergreen = previous
    ? JSON.parse(read(previous, PROTECTED_ARTIFACT, EVERGREEN_FILE))
    : { fullRuns: [], files: [] };
  const known = new Set(list.fullRuns);
  for (const artifact of mainArtifacts(repo, FULL_ARTIFACT, gh)) {
    if (known.has(artifact.runId)) continue;
    const before = list.files.length;
    list = addPasses(list, passedFiles(read(artifact, FULL_ARTIFACT, "results.jsonl")), artifact.runId);
    log(`full measurement of run ${artifact.runId}: ${list.files.length - before} test(s) new to the list`);
  }
  log(`ever-green tests: ${list.files.length}`);
  return list;
}

function required(args: string[], name: string): string {
  const value = args[args.indexOf(name) + 1];
  if (!args.includes(name) || !value) throw new Error(`missing ${name}`);
  return value;
}

function main(): void {
  const [command, ...args] = process.argv.slice(2);
  const write = (path: string, list: Evergreen) => writeFileSync(path, JSON.stringify(list) + "\n");
  if (command === "collect") {
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Error("GITHUB_REPOSITORY is not set");
    write(required(args, "--out"), collect(repo, ghWithRetry));
  } else if (command === "add") {
    const path = required(args, "--list");
    const passes = passedFiles(readFileSync(required(args, "--results"), "utf8"));
    write(path, addPasses(JSON.parse(readFileSync(path, "utf8")), passes));
  } else throw new Error("usage: test262-evergreen.ts collect|add …");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
