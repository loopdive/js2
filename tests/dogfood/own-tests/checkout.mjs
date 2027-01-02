// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A package's repository at the tag of the measured release, made ready to run: what only the release contains is added
// to it, and its test files import the test frameworks of `frameworks/` in place of the real ones.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, relative } from "node:path";

import { hasPopularEntry, installOnce, installPopular, setupPopular } from "../popular/setup.mjs";
import * as ts from "typescript";
import { addComputedImports } from "./computed-imports.mjs";
import { specifierFrom, withFirstLine } from "./mocks.mjs";
import { addOwnModules } from "./replaced-modules.mjs";
import { REGISTRY_SOURCE } from "./registry.mjs";

const HERE = import.meta.dirname;
const FRAMEWORKS = {
  assert: "assert",
  "node:assert": "assert",
  "assert/strict": "assert-strict",
  "node:assert/strict": "assert-strict",
  "@fast-check/vitest": "fast-check",
  "@jest/globals": "jest",
  ava: "ava",
  tap: "tap",
  tape: "tap",
  "node:test": "node-test",
  mocha: "mocha",
  ubqtest: "ubqtest",
  uvu: "uvu",
  "uvu/assert": "uvu-assert",
  vitest: "vitest",
};
/** CommonJS gets these as the function that they are. */
const CALLABLE = new Set(["assert", "assert-strict", "ava", "node-test", "tap"]);
const HOOKS = ["afterAll", "afterEach", "beforeAll", "beforeEach"];
/** What these frameworks put into the global scope of a test file. `globals.js` of a program puts them there. */
export const GLOBALS = {
  mocha: ["after", "afterEach", "before", "beforeEach", "context", "describe", "it", "specify"],
  jest: [...HOOKS, "describe", "expect", "it", "jest", "test"],
  vitest: [...HOOKS, "assert", "describe", "expect", "expectTypeOf", "it", "onTestFinished", "test", "vi"],
};
export const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])([^"'\n]+)\2/g;
const SPECIFIER_AND_END = new RegExp(`${SPECIFIER.source}(\\s*\\))?`, "g");
const SCRIPT = /\.[cm]?[jt]sx?$/;

const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** The tests' own dependencies, installed once for each lockfile beside the packages themselves. */
export function testDependencies() {
  const hash = createHash("sha256")
    .update(readFileSync(join(HERE, "package-lock.json")))
    .digest("hex")
    .slice(0, 16);
  return installOnce(HERE, join(installPopular(), `own-tests-${hash}`));
}

/** The published package: one of the popular ones, or installed beside the tests' dependencies. */
function releaseOf(name, dependencies) {
  if (hasPopularEntry(name)) return setupPopular(name);
  const root = join(dependencies, "node_modules", name);
  return { root, version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version };
}

/** Tells a checkout of some parts of a repository from one of others. */
const partsHash = ({ folders, submodules }) =>
  folders || submodules
    ? `-${createHash("sha256")
        .update(JSON.stringify([folders, submodules]))
        .digest("hex")
        .slice(0, 8)}`
    : "";

/** The repository at the commit of the pin, as it was there: an earlier run changed its tests and left files. */
function clone(root, { repo, commit, folders, submodules }) {
  if (existsSync(root)) {
    git(root, "checkout", "-q", "-f", commit);
    return git(root, "clean", "-q", "-ffdx");
  }
  mkdirSync(dirname(root), { recursive: true });
  const fresh = mkdtempSync(join(dirname(root), "clone-"));
  try {
    git(fresh, "init", "-q");
    git(fresh, "remote", "add", "origin", repo);
    // Of a repository of many packages only the folders that the tests need.
    if (folders) git(fresh, "sparse-checkout", "set", ...folders);
    git(fresh, "fetch", "-q", "--depth", "1", ...(folders ? ["--filter=blob:none"] : []), "origin", commit);
    git(fresh, "checkout", "-q", commit);
    if (submodules) git(fresh, "submodule", "update", "-q", "--init", "--depth", "1", ...submodules);
    renameSync(fresh, root);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

/** Adds the files of the published package that its repository does not have: what its build writes. */
function addPublishedFiles(from, to) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    if (!existsSync(target)) cpSync(source, target, { recursive: true });
    else if (entry.isDirectory()) addPublishedFiles(source, target);
  }
}

/** Links a package into a folder of packages. */
function linkPackage(source, target) {
  mkdirSync(dirname(target), { recursive: true });
  symlinkSync(source, target, "dir");
}

/** The places of the packages that the one at `root` depends on, by name. */
function dependenciesOf(root) {
  const manifest = join(root, "package.json");
  const { dependencies, optionalDependencies, peerDependencies } = JSON.parse(readFileSync(manifest, "utf8"));
  const places = new Map();
  for (const name of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies })) {
    const folders = createRequire(manifest).resolve.paths(name) ?? [];
    const place = folders.map((folder) => join(folder, name)).find((path) => existsSync(path));
    if (place) places.set(name, realpathSync(place));
  }
  return places;
}

/**
 * Gives the repository the versions that the published package depends on, where the tests' own may have others. They are
 * copies: where they are installed they find the published package itself. What they need in turn stays where it is.
 */
export function copyDependencies(from, base) {
  const published = realpathSync(from);
  const own = dependenciesOf(from);
  for (const [name, source] of own) {
    const copy = join(base, "node_modules", name);
    if (existsSync(copy)) continue;
    cpSync(source, copy, { recursive: true, filter: (path) => basename(path) !== "node_modules" });
    for (const [needed, place] of dependenciesOf(source))
      if (place !== published && place !== own.get(needed)) linkPackage(place, join(copy, "node_modules", needed));
  }
}

/**
 * By the package's name the tests' own dependencies mean the repository, where they extend the package, as `ajv-formats`
 * does for `ajv`. Installed beside the tests of all packages they would find another copy of it.
 */
export function linkRepository(name, dependencies, base) {
  linkPackage(base, join(base, "node_modules", name));
  const { packages } = JSON.parse(readFileSync(join(dependencies, "package-lock.json"), "utf8"));
  const helpers = Object.keys(packages).filter((place) => packages[place].peerDependencies?.[name]);
  // One inside another package comes with that package.
  for (const place of new Set(helpers.map((helper) => helper.split("/node_modules/")[0])))
    cpSync(join(dependencies, place), join(base, place), { recursive: true });
}

/** Larger ones are data that no test reads as a file. */
const MOST_BYTES = 1 << 18;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * The text files and links of a repository, by the paths that a program has whose root directory is `root`.
 * @param isBuilt whether the release's build wrote a file: tests import such files, and do not read them
 */
function filesIn(root, isBuilt, directory = "", found = { texts: {}, links: [] }) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (["node_modules", ".git", ".own-tests"].includes(entry.name) || entry.name.startsWith("own-tests-")) continue;
    const path = join(directory, entry.name);
    const inProgram = `/${path.replaceAll("\\", "/")}`;
    if (entry.isDirectory()) filesIn(root, isBuilt, path, found);
    if (entry.isSymbolicLink()) found.links.push([readlinkSync(join(root, path)), inProgram]);
    if (!entry.isFile() || isBuilt(path) || statSync(join(root, path)).size > MOST_BYTES) continue;
    try {
      found.texts[inProgram] = utf8.decode(readFileSync(join(root, path)));
    } catch {
      // Not a text, which is all that the option takes.
    }
  }
  return found;
}

/** The module that makes the repository's symbolic links in a compiled program, which begins with texts alone. */
export const LINKS = "links.js";
const linksSource = (links) =>
  `import { mkdirSync, symlinkSync } from "node:fs";
import { dirname } from "node:path";
for (const [target, path] of ${JSON.stringify(links)}) {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}
`;

const IS_MODULE = /^\s*(?:import\s*["'{*\w]|export\s)/m;

/** The test as the package's own test run compiles it, where that means something else than what js2 and Node do. */
const transpiled = (source, file, options) =>
  ts.transpileModule(source, {
    fileName: options.jsx ? `${file}x` : file,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      ...ts.convertCompilerOptionsFromJson(options, ".").options,
    },
  }).outputText;

/** Jest and Vitest give every module the two names of CommonJS. */
const PLACES = {
  __dirname: "const __dirname = import.meta.dirname;",
  __filename: "const __filename = import.meta.filename;",
};

/** Whether a file uses a name and does not declare it itself. */
const usesGlobal = (source, name) =>
  new RegExp(`(?<![.\\w$])${name}\\b`).test(source) && !new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`).test(source);

export function rewriteTest(source, { toFrameworks, givesPlaces }) {
  const rewritten = source.replace(SPECIFIER_AND_END, (match, head, quote, name, end = "") => {
    if (!Object.hasOwn(FRAMEWORKS, name)) return match;
    const framework = FRAMEWORKS[name];
    const isCall = head.startsWith("require") && CALLABLE.has(framework);
    return `${head}${quote}${toFrameworks}/${framework}.js${quote}${end}${isCall ? ".default" : ""}`;
  });
  const isModule = IS_MODULE.test(source);
  const places = isModule && givesPlaces ? Object.keys(PLACES).filter((name) => usesGlobal(source, name)) : [];
  return withFirstLine(rewritten, places.map((name) => PLACES[name]).join(""));
}

/** Puts the test frameworks beside the package's files and answers where. */
export function addFrameworks(root) {
  const frameworks = join(root, ".own-tests");
  rmSync(frameworks, { recursive: true, force: true });
  cpSync(join(HERE, "frameworks"), frameworks, { recursive: true });
  copyFileSync(join(HERE, "../standalone-node-assert.js"), join(frameworks, "assert.js"));
  writeFileSync(join(frameworks, "registry-of-node.ts"), REGISTRY_SOURCE);
  writeFileSync(join(frameworks, "package.json"), '{ "type": "module" }\n');
  return frameworks;
}

/**
 * @returns {Promise<{ root: string, base: string, version: string, testFiles: string[], deferred: Map<string, string>,
 * computing: string[], privateFiles: string }>} `deferred`: the test files that do not run here, each with the reason; `computing`: those with names that Node has to
 * find (`computed-imports.mjs`); `privateFiles`: the JSON file of what a compiled program can read
 */
export async function setupOwnTests(name, pin) {
  const dependencies = testDependencies();
  const release = releaseOf(name, dependencies);
  const place = join(dependencies, "packages", `${name}-${pin.commit.slice(0, 12)}${partsHash(pin)}`);
  clone(place, pin);
  const root = realpathSync(place);
  const files = git(root, "ls-files", ...(pin.folders ?? []))
    .split("\n")
    .filter((file) => existsSync(join(root, file)));
  const pattern = new RegExp(pin.tests);
  const testFiles = files.filter((file) => pattern.test(file)).sort();
  if (testFiles.length === 0) throw new Error(`${name} ${pin.tag} has no test file ${pin.tests}`);

  const base = join(root, pin.directory ?? "");
  addPublishedFiles(release.root, base);
  linkRepository(name, dependencies, base);
  copyDependencies(release.root, base);
  // The repository's own script that writes test files.
  if (pin.prepare) execFileSync(process.execPath, [pin.prepare], { cwd: root, stdio: "pipe" });
  const frameworks = addFrameworks(root);

  const isTestCode = (file) => pattern.test(file) || /(?:^|\/)(?:tests?|specs?|__tests__|__utils)\//.test(file);
  // Fixtures are what the tests read. Some are code of theirs, which may name a framework.
  const isFixture = (file) => !pattern.test(file) && /\/fixtures\//.test(file);
  const reasons = Object.entries(pin.deferred ?? {}).map(([files, reason]) => [new RegExp(files), reason]);
  const deferred = new Map(
    testFiles.flatMap((file) => {
      const reason = reasons.find(([files]) => files.test(file))?.[1];
      return reason ? [[file, reason]] : [];
    }),
  );
  const testCode = files.filter((path) => SCRIPT.test(extname(path)) && isTestCode(path));
  for (const file of testCode) {
    const path = join(root, file);
    const text = readFileSync(path, "utf8");
    const isCompiled = pin.compilerOptions && !isFixture(file);
    const rewritten = rewriteTest(isCompiled ? transpiled(text, file, pin.compilerOptions) : text, {
      toFrameworks: specifierFrom(path, frameworks),
      givesPlaces: ["jest", "vitest"].includes(pin.framework) && !isFixture(file),
    });
    if (rewritten !== text) writeFileSync(path, rewritten);
  }
  for (const file of testFiles.filter((name) => !deferred.has(name))) {
    try {
      await addOwnModules(root, file, pin.framework);
    } catch (error) {
      deferred.set(file, `replaces modules: ${error.message}`);
    }
  }
  const computing = testCode.filter((file) => !isFixture(file) && addComputedImports(root, file));
  const privateFiles = join(frameworks, "files.json");
  const inRepository = new Set(files);
  const isBuilt = (path) => !inRepository.has(path) && existsSync(join(release.root, relative(base, join(root, path))));
  const { texts, links } = filesIn(root, isBuilt);
  // A test can look for the repository itself.
  texts["/.git/HEAD"] = readFileSync(join(root, ".git/HEAD"), "utf8");
  writeFileSync(privateFiles, JSON.stringify(texts));
  if (links.length > 0) writeFileSync(join(frameworks, LINKS), linksSource(links));
  return { root, base, version: release.version, testFiles, deferred, computing, privateFiles };
}
