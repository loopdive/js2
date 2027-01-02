#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/move-to-package.mjs — moves a folder of `src/` into a package of this repository and rewrites every import
// that crosses the new boundary (#10820).
//
//   node scripts/move-to-package.mjs src/<folder> packages/<name>
//   node scripts/move-to-package.mjs 'src/<folder>/<start>*' packages/<name>
//   node scripts/move-to-package.mjs src/<folder> 'src/<other>/<start>*' packages/<name>
//
// The package's `package.json` must exist; the script adds the link that names the package. A module keeps its path
// below the folder, so `src/<folder>/mir.ts` becomes `<package>/mir.js` for its importers. Files chosen by the start of their
// names keep their folder, too: `<package>/<folder>/<start>x.js`. An import inside one
// package stays relative. An import into another package names that package where names resolve, which is below
// `packages/`, and is a path everywhere else (`canNamePackages`).
//
// Run it again with the same arguments on a branch that has merged the move: it moves the files that the branch
// added to the old folder and rewrites the imports that the branch added. Git may have put an edited or a new file into the
// package already: an import in it that leads nowhere is read from where the file was before.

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

/** What one source of a move selects: the start of its paths, and the part of it that the package does not keep. */
function sourceOf(from) {
  if (!from.endsWith("*")) return { from, prefix: `${from}/`, dropped: `${from}/` };
  return { from, prefix: from.slice(0, -1), dropped: `${posix.dirname(posix.dirname(from))}/` };
}

const withoutExtension = (path) => path.replace(MODULE, "");

/**
 * Moves the tracked files of `from`, folders or `<folder>/<start>*`, into the package at `to` and rewrites the imports that the move crosses.
 *
 * @returns {{ moved: number, rewritten: number, unexported: string[], mentions: string[] }} how many files moved and
 *   how many had imports rewritten, the modules that another package now imports and that their package does not
 *   export yet, and the files that still name the old folder as text.
 */
export function moveToPackage(repoRoot, from, to) {
  const git = gitIn(repoRoot);
  const tracked = (...paths) =>
    git("ls-files", "-z", "--", ...paths)
      .split("\0")
      .filter(Boolean);
  linkPackage(repoRoot, git, to);
  const packages = workspacePackages(repoRoot);
  const target = packages.find(({ folder }) => folder === to);
  const sources = from.map(sourceOf);
  const modules = new Set(tracked().map(withoutExtension));

  /** Where a path is after the move. A README at the top of the folder becomes the package's own. */
  const after = (path) => {
    const source = sources.find(({ prefix }) => path.startsWith(prefix));
    if (!source) return path;
    if (path === `${source.from}/README.md`) return `${to}/README.md`;
    return `${target.modules}/${path.slice(source.dropped.length)}`;
  };

  /** The module that a file imports by a relative path, also where git moved the file and the path is still the old one. */
  const moduleOf = (importer, written) => {
    const path = written.split("?")[0];
    const from = (file) => posix.normalize(posix.join(dirname(file), path));
    const isModule = (each) => modules.has(withoutExtension(each));
    const here = from(importer);
    if (!importer.startsWith(`${target.modules}/`) || isModule(here)) return here;
    const inPackage = importer.slice(target.modules.length + 1);
    const before = sources.map(({ prefix, dropped }) => [prefix, dropped + inPackage]);
    const former = before.filter(([prefix, file]) => file.startsWith(prefix)).map(([, file]) => from(file));
    return former.find((each) => isModule(each) || isModule(after(each))) ?? here;
  };

  const unexported = new Set();
  /** How a file names a module after the move, both given by their paths after it. */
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

  let rewritten = 0;
  for (const path of tracked().filter((each) => MODULE.test(each))) {
    const text = readFileSync(join(repoRoot, path), "utf8");
    const crosses = (written) =>
      after(path) !== path ||
      after(moduleOf(path, written)) !== posix.normalize(posix.join(dirname(path), written.split("?")[0]));
    if (![...text.matchAll(RELATIVE)].some(([, written]) => crosses(written))) continue;

    let next = text;
    for (const literal of moduleLiterals(path, text)) {
      const written = literal.text;
      if (!written.startsWith(".") || !crosses(written)) continue;
      const query = written.includes("?") ? written.slice(written.indexOf("?")) : "";
      const name = nameOf(after(path), after(moduleOf(path, written))) + query;
      next = next.slice(0, literal.getStart() + 1) + name + next.slice(literal.getEnd() - 1);
    }
    if (next === text) continue;
    writeFileSync(join(repoRoot, path), next);
    rewritten++;
  }

  const files = tracked(...from);
  for (const path of files) {
    mkdirSync(join(repoRoot, dirname(after(path))), { recursive: true });
    git("mv", path, after(path));
  }
  return {
    moved: files.length,
    rewritten,
    unexported: [...unexported].sort(),
    mentions: [...new Set(sources.flatMap(({ prefix }) => filesNaming(git, prefix)))],
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const from = process.argv.slice(2).map((path) => path.replace(/\/$/, ""));
  const to = from.pop();
  if (
    !from.length ||
    !from.every((each) => each.startsWith("src/")) ||
    !existsSync(join(repoRoot, to, "package.json"))
  ) {
    console.error("usage: node scripts/move-to-package.mjs <folder under src/>... <folder with the package.json>");
    process.exit(2);
  }
  const { moved, rewritten, unexported, mentions } = moveToPackage(repoRoot, from, to);
  console.log(`moved ${moved} files to ${to}, rewrote the imports of ${rewritten} files`);
  for (const entry of unexported) console.log(`not exported yet, add it to the package's exports: ${entry}`);
  if (mentions.length)
    console.log(`still name ${from.join(" or ")} as text, check by hand:\n  ${mentions.join("\n  ")}`);
}
