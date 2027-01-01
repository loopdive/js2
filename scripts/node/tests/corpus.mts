// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which of Node's test files a run covers, and which of them the reviewed list puts out of scope. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { git } from "./fetch.mjs";

const SUITES = ["parallel", "es-module"];

export interface ScopeRule {
  readonly prefix: string;
  readonly reason: string;
}

/** The reviewed list. A file is out of scope only through a row here. */
export const OUT_OF_SCOPE: readonly ScopeRule[] = JSON.parse(
  readFileSync(new URL("out-of-scope.json", import.meta.url), "utf8"),
);

/**
 * Every test file of `commit`, as `<suite>/<file>`: what Node's own runner picks up (`test-*.js`, `.mjs`, `.cjs`).
 * Listed from the commit, not from the tree, so that a file absent there stays in the denominator.
 */
export function testFiles(checkout: string, commit: string): string[] {
  return SUITES.flatMap((suite) =>
    git(checkout, "ls-tree", "--name-only", `${commit}:test/${suite}`)
      .split("\n")
      .filter((name) => /^test-.*\.[cm]?js$/.test(name))
      .map((name) => `${suite}/${name}`)
      .sort(),
  );
}

/** The files a list names, one per line, each once; throws on a line that is none of `all`. */
export function listedFiles(list: string, all: readonly string[]): string[] {
  const listed = [...new Set(list.split(/\r?\n/).filter(Boolean))];
  const known = new Set(all);
  const unknown = listed.filter((file) => !known.has(file));
  if (unknown.length > 0) throw new Error(`not a Node test: ${unknown.join(", ")}`);
  return listed;
}

/** `size` of `files`, chosen by `seed`: the same seed always gives the same files, and a larger size only adds some. */
export function sampleFiles(files: readonly string[], size: number, seed: string): string[] {
  const rank = (file: string) => createHash("sha256").update(`${seed}\n${file}`).digest("hex");
  return files
    .map((file) => ({ file, rank: rank(file) }))
    .sort((a, b) => (a.rank < b.rank ? -1 : 1))
    .slice(0, size)
    .map(({ file }) => file)
    .sort();
}

/** Why `file` is out of scope, or undefined. */
export function outOfScopeReason(file: string, rules: readonly ScopeRule[] = OUT_OF_SCOPE): string | undefined {
  return rules.find(({ prefix }) => file.startsWith(prefix))?.reason;
}
