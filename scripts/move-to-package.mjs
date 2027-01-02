#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/move-to-package.mjs — moves folders of `src/` into packages of this repository and rewrites every import that
// crosses a new boundary (#10820).
//
// `packages/moves.json` lists every move there has been: what moved (`src/<folder>`, or `src/<folder>/<start>*` for the
// files whose names start so) and its package. For a new one, write the package's `package.json`, add a row, and run
//
//   node scripts/move-to-package.mjs
//
// A module keeps its path below the folder, so `src/<folder>/mir.ts` becomes `<package>/mir.js` for its importers. Files
// chosen by the start of their names keep their folder, too: `<package>/<folder>/<start>x.js`. An import inside one
// package stays relative. An import into another package names that package where names resolve, which is below
// `packages/`, and is a path everywhere else (`canNamePackages`).
//
// A branch that has merged moves runs the same command: it moves the files that the branch added to an old folder and
// rewrites the imports that the branch added. Git may have put an edited or a new file into the package already: an import
// in it that leads nowhere is read from where the file was before.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { moduleUsages } from "./check-compiler-boundaries.mjs";
import {
  canNamePackages,
  exportsModule,
  PACKAGE_LINKS,
  packageOf,
  workspacePackages,
} from "./lib/workspace-packages.mjs";

const MODULE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const RELATIVE = /["'`](\.{1,2}\/[^"'`\n]*)["'`]/g;
/** vitest's calls that take a module's name, which the gates' scanner does not read: `vi.mock("../src/x.js")`. */
const MOCKING_CALLS = new Set(["mock", "doMock", "unmock", "doUnmock", "importActual", "importMock"]);

/** `git` in a repository, without the variables by which a hook names the repository that it runs in. */
const gitIn = (repoRoot) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return (...args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28, env });
};

/** `git grep` ends with status 1 where nothing matches. */
function filesNaming(git, text) {
  try {
    return git("grep", "-l", "-F", "-e", text).split("\n").filter(Boolean);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

/** The literals that name a module in a file, last first: the ones the gates read and the ones vitest's calls take. */
function moduleLiterals(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = moduleUsages(source).map(({ usage }) => usage);
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isIdentifier(callee)
          ? callee.text
          : "";
      if (MOCKING_CALLS.has(name)) found.push(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found
    .filter((literal) => literal && ts.isStringLiteralLike(literal))
    .sort((one, other) => other.getStart() - one.getStart());
}

/** The link that names a package, made where it is missing. */
function linkPackage(repoRoot, git, folder) {
  const { name } = JSON.parse(readFileSync(join(repoRoot, folder, "package.json"), "utf8"));
  const link = join(repoRoot, PACKAGE_LINKS, name);
  if (existsSync(link)) return;
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(relative(dirname(link), join(repoRoot, folder)), link);
  git("add", "--", posix.join(PACKAGE_LINKS, name));
}

/** One row of the table: the start of the paths that move, the part of it that the package does not keep, the package. */
function moveOf(packages, [from, to]) {
  const named = from.endsWith("*");
  if (from.split("/").length < (named ? 3 : 2)) throw new Error(`${from} names no folder below src/`);
  const prefix = named ? from.slice(0, -1) : `${from}/`;
  const dropped = named ? `${posix.dirname(posix.dirname(from))}/` : prefix;
  const target = packages.find(({ folder }) => folder === to);
  return { from, to, prefix, dropped, modules: `${target.modules}/` };
}

const withoutExtension = (path) => path.replace(MODULE, "");
const beside = (file, written) => posix.normalize(posix.join(dirname(file), written.split("?")[0]));

/** Where a path is after the moves. A README at the top of a folder becomes the package's own. */
function after(moves, path) {
  const move = moves.find(({ prefix }) => path.startsWith(prefix));
  if (!move) return path;
  if (path === `${move.from}/README.md`) return `${move.to}/README.md`;
  return move.modules + path.slice(move.dropped.length);
}

/** The module that a file imports by a relative path, after the moves. Git may have moved the file and left the path. */
function moduleOf(moves, isModule, importer, written) {
  const here = beside(importer, written);
  if (isModule(here)) return after(moves, here);
  const former = moves
    .filter(({ modules }) => importer.startsWith(modules))
    .map(({ prefix, dropped, modules }) => [prefix, dropped + importer.slice(modules.length)])
    .filter(([prefix, file]) => file.startsWith(prefix))
    .map(([, file]) => after(moves, beside(file, written)));
  return former.find(isModule) ?? after(moves, here);
}

/**
 * Carries out the moves of a table, `{ [what moves]: package }`, as far as they are still to do.
 *
 * @returns {{ moved: number, rewritten: number, unexported: string[], mentions: string[] }} how many files moved and
 *   how many had imports rewritten, the modules that another package now imports and that their package does not
 *   export yet, and the files that still name a folder as text from which files moved.
 */
export function moveToPackages(repoRoot, table) {
  const git = gitIn(repoRoot);
  const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
  for (const folder of new Set(Object.values(table))) linkPackage(repoRoot, git, folder);
  const packages = workspacePackages(repoRoot);
  const moves = Object.entries(table).map((row) => moveOf(packages, row));
  const files = tracked.filter((path) => after(moves, path) !== path);
  const taken = files.map((path) => after(moves, path)).filter((path) => tracked.includes(path));
  if (taken.length) throw new Error(`already in the package: ${taken.join(", ")}`);
  const modules = new Set(tracked.flatMap((path) => [path, after(moves, path)]).map(withoutExtension));
  const isModule = (path) => modules.has(withoutExtension(path));

  const unexported = new Set();
  /** How a file names a module, both given by their paths after the moves. */
  const nameOf = (importer, module) => {
    const [importing, holding] = [packageOf(packages, importer), packageOf(packages, module)];
    const inPackage = holding && posix.relative(holding.modules, module);
    if (importing && holding && importing !== holding && !exportsModule(holding, inPackage)) {
      unexported.add(`${holding.name}: ./${inPackage}`);
    }
    if (importing === holding || !canNamePackages(importer)) {
      const path = posix.relative(dirname(importer), module);
      return path.startsWith(".") ? path : `./${path}`;
    }
    if (!holding) throw new Error(`${importer} is in a package and imports ${module}, which is in none`);
    return `${holding.name}/${inPackage}`;
  };

  // Everything is known before the first file changes, so a fault leaves the tree as it was.
  const texts = new Map();
  for (const path of tracked.filter((each) => MODULE.test(each))) {
    const text = readFileSync(join(repoRoot, path), "utf8");
    const target = (written) => moduleOf(moves, isModule, path, written);
    const crosses = (written) => after(moves, path) !== path || target(written) !== beside(path, written);
    if (![...text.matchAll(RELATIVE)].some(([, written]) => crosses(written))) continue;

    let next = text;
    for (const literal of moduleLiterals(path, text)) {
      const written = literal.text;
      if (!written.startsWith(".") || !crosses(written)) continue;
      const query = written.includes("?") ? written.slice(written.indexOf("?")) : "";
      const name = nameOf(after(moves, path), target(written)) + query;
      next = next.slice(0, literal.getStart() + 1) + name + next.slice(literal.getEnd() - 1);
    }
    if (next !== text) texts.set(path, next);
  }

  for (const [path, text] of texts) writeFileSync(join(repoRoot, path), text);
  for (const path of files) {
    mkdirSync(join(repoRoot, dirname(after(moves, path))), { recursive: true });
    git("mv", path, after(moves, path));
  }
  const left = moves.filter(({ prefix }) => files.some((path) => path.startsWith(prefix)));
  return {
    moved: files.length,
    rewritten: texts.size,
    unexported: [...unexported].sort(),
    mentions: [...new Set(left.flatMap(({ prefix }) => filesNaming(git, prefix)))].sort(),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const table = JSON.parse(readFileSync(join(repoRoot, "packages/moves.json"), "utf8"));
  const { moved, rewritten, unexported, mentions } = moveToPackages(repoRoot, table);
  console.log(`moved ${moved} files, rewrote the imports of ${rewritten} files`);
  for (const entry of unexported) console.log(`not exported yet, add it to the package's exports: ${entry}`);
  if (mentions.length) console.log(`still name an old folder as text, check by hand:\n  ${mentions.join("\n  ")}`);
}
