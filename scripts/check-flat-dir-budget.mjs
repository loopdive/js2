#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Count immediate TypeScript sources in every compiler directory. The old
// stricter rule for src and src/ir still applies below the hard limit.
// Compare names, never file contents, even for large moves between folders.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { changedPaths, changeSetAllowances, resolveChangeBase } from "./lib/change-scope.mjs";
import { isSource, listSources } from "./lib/sources.mjs";
import { COMPILER_PATHS } from "./lib/workspace-packages.mjs";

const LIMIT = 40;
const STRICT = ["src", "src/ir"];
const argv = process.argv.slice(2);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function option(name, fallback) {
  const index = argv.indexOf(name);
  return resolve(repo, index < 0 ? fallback : argv[index + 1]);
}
const root = realpathSync(option("--root", "."));
const file = option("--baseline", "scripts/flat-dir-budget-baseline.json");
const budgets = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;

function folders(paths) {
  const result = new Map(STRICT.map((dir) => [dir, new Set()]));
  for (const path of paths) {
    const dir = dirname(path);
    if (!result.has(dir)) result.set(dir, new Set());
    result.get(dir).add(path);
  }
  return result;
}

// Keep the no-git snapshot small. Only strict folders and existing excess
// need a record. The post-merge writer banks drops without raising a limit.
function snapshot(current, previous) {
  const next = {};
  for (const [dir, paths] of current) {
    if (!STRICT.includes(dir) && paths.size <= LIMIT) continue;
    const count = Math.min(previous?.[dir] ?? paths.size, paths.size);
    next[dir] = count;
    if (count < previous?.[dir]) console.log(`banked ${dir}/*.ts ${previous[dir]} → ${count}`);
  }
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
}

function compare(base, how) {
  const failures = [];
  let before, current, grants;
  if (base) {
    const names = execFileSync("git", ["ls-tree", "-rz", "--name-only", base, "--", ...COMPILER_PATHS], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const paths = new Set(names.split("\0").filter(isSource));
    before = folders(paths);
    const changed = changedPaths(root, base, ...COMPILER_PATHS);
    if (!changed) throw new Error(`Cannot read source changes against ${base}`);
    for (const path of changed) {
      if (!isSource(path)) continue;
      if (existsSync(join(root, path))) paths.add(path);
      else paths.delete(path);
    }
    current = folders(paths);
    grants = new Map();
    for (const [path, issues] of changeSetAllowances(root, base, "flat-dir-budget-allow")) {
      grants.set(path.replace(/\s+#.*$/, "").trim(), issues);
    }
  } else {
    current = folders(listSources(root));
  }
  for (const [dir, paths] of current) {
    const prior = before?.get(dir) ?? new Set();
    const count = base ? prior.size : (budgets[dir] ?? LIMIT);
    const growth = paths.size - count;
    if (growth <= 0) continue;
    const label = `${dir}/*.ts: ${count} → ${paths.size}`;
    if (paths.size > LIMIT) {
      failures.push(`${label} (limit ${LIMIT}, no grants)`);
    } else if (STRICT.includes(dir)) {
      if (!base) {
        failures.push(`${label} (+${growth}; committed budget, ${how})`);
        continue;
      }
      const added = [...paths].filter((path) => !prior.has(path));
      const allowed = added.filter((path) => grants.has(path));
      if (growth > allowed.length) {
        failures.push(
          `${label} (+${growth}, ${allowed.length} granted; base: ${how})\n      not granted: ${added.filter((path) => !grants.has(path)).join(", ")}`,
        );
      }
      for (const path of allowed) console.log(`granted ${path} by ${grants.get(path).join(", ")}`);
    }
  }
  if (failures.length) {
    console.error("flat-dir budget: FAIL. Group related sources in a subfolder.", ...failures.map((f) => "\n  " + f));
    process.exit(1);
  }
  console.log(`flat-dir budget: OK — ${current.size} directories checked (${how})`);
}

if (argv.includes("--update")) snapshot(folders(listSources(root)));
else if (!budgets) throw new Error(`Missing directory baseline at ${file}`);
else if (argv.includes("--update-on-decrease")) snapshot(folders(listSources(root)), budgets);
else {
  const { base, how } = resolveChangeBase(root);
  compare(base, how);
}
