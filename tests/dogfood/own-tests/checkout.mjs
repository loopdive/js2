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
  renameSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join } from "node:path";

import { cacheRoot, installOnce, setupPopular } from "../popular/setup.mjs";
import { addComputedImports } from "./computed-imports.mjs";
import { addMockedModules, specifierFrom, withFirstLine } from "./mocks.mjs";
import { REGISTRY_SOURCE } from "./registry.mjs";

const HERE = import.meta.dirname;
const FRAMEWORKS = {
  assert: "assert",
  "node:assert": "assert",
  "assert/strict": "assert-strict",
  "node:assert/strict": "assert-strict",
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
const MOCHA = ["after", "afterEach", "before", "beforeEach", "context", "describe", "it", "specify"];
export const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])([^"'\n]+)\2/g;
const SPECIFIER_AND_END = new RegExp(`${SPECIFIER.source}(\\s*\\))?`, "g");
const SCRIPT = /\.[cm]?[jt]sx?$/;

const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The tests' own dependencies, installed once for each lockfile beside the packages themselves. */
export function testDependencies() {
  const hash = createHash("sha256")
    .update(readFileSync(join(HERE, "package-lock.json")))
    .digest("hex")
    .slice(0, 16);
  return installOnce(HERE, join(cacheRoot(), `own-tests-${hash}`));
}

/** The repository at the commit of the pin, as it was there: an earlier run changed its tests and left files. */
function clone(root, { repo, tag, commit }) {
  if (existsSync(root)) {
    git(root, "checkout", "-q", "-f", commit);
    return git(root, "clean", "-q", "-ffdx");
  }
  mkdirSync(dirname(root), { recursive: true });
  const fresh = mkdtempSync(join(dirname(root), "clone-"));
  try {
    execFileSync("git", ["clone", "-q", "--depth", "1", "--branch", tag, repo, fresh], { stdio: "pipe" });
    const head = git(fresh, "rev-parse", "HEAD");
    if (head !== commit) throw new Error(`${repo} ${tag} is ${head}, expected ${commit}`);
    renameSync(fresh, root);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

/** Adds the files of the published package that its repository does not have: what its build writes. */
function addPublishedFiles(from, to) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    if (entry.name === "node_modules") {
      // The versions that this package, and no other of the installation, depends on.
      if (!existsSync(target)) symlinkSync(source, target, "dir");
    } else if (!existsSync(target)) cpSync(source, target, { recursive: true });
    else if (entry.isDirectory()) addPublishedFiles(source, target);
  }
}

/** Larger ones are data that no test reads as a file. */
const MOST_BYTES = 1 << 18;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The text files and links of a directory, by the paths that a program has whose root directory is `root`. */
function filesIn(root, directory, found = { texts: {}, links: [] }) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (["node_modules", ".git", ".own-tests"].includes(entry.name) || entry.name.startsWith("own-tests-")) continue;
    const path = join(directory, entry.name);
    const inProgram = `/${path.replaceAll("\\", "/")}`;
    if (entry.isDirectory()) filesIn(root, path, found);
    if (entry.isSymbolicLink()) found.links.push([readlinkSync(join(root, path)), inProgram]);
    if (!entry.isFile() || statSync(join(root, path)).size > MOST_BYTES) continue;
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

/** The module that says which file's tests come next, inside the folder of frameworks. */
export const announcementOf = (file) => `begin/${file.replaceAll("/", "__")}.js`;

const IS_MODULE = /^\s*(?:import\s*["'{*\w]|export\s)/m;

export function rewriteTest(source, { toFrameworks, usesMocha, announcement }) {
  const rewritten = source.replace(SPECIFIER_AND_END, (match, head, quote, name, end = "") => {
    if (!Object.hasOwn(FRAMEWORKS, name)) return match;
    const framework = FRAMEWORKS[name];
    const isCall = head.startsWith("require") && CALLABLE.has(framework);
    return `${head}${quote}${toFrameworks}/${framework}.js${quote}${end}${isCall ? ".default" : ""}`;
  });
  const isModule = IS_MODULE.test(source);
  // A module waits for what it imports: so for the test file before it, even one that awaits.
  const first = isModule && announcement ? `import "${toFrameworks}/${announcement}";` : "";
  if (!usesMocha) return first + rewritten;
  const names = MOCHA.filter((name) => new RegExp(`\\b${name}\\b`).test(source));
  const line = isModule
    ? `import { ${names.join(", ")} } from "${toFrameworks}/mocha.js";`
    : `var { ${names.join(", ")} } = require("${toFrameworks}/mocha.js");`;
  return withFirstLine(rewritten, first + line);
}

/** Puts the test frameworks beside the package's files and answers where. */
export function addFrameworks(root) {
  const frameworks = join(root, ".own-tests");
  rmSync(frameworks, { recursive: true, force: true });
  cpSync(join(HERE, "frameworks"), frameworks, { recursive: true });
  copyFileSync(join(HERE, "../standalone-node-assert.js"), join(frameworks, "assert.js"));
  writeFileSync(join(frameworks, "registry-of-node.ts"), REGISTRY_SOURCE);
  writeFileSync(join(frameworks, "package.json"), '{ "type": "module" }\n');
  mkdirSync(join(frameworks, "begin"));
  return frameworks;
}

/**
 * @returns {Promise<{ root: string, base: string, version: string, testFiles: string[], deferred: Map<string, string>,
 * computing: string[], privateFiles: string }>} `deferred`: the test files that do not run here, each with the reason; `computing`: those with names that Node has to
 * find (`computed-imports.mjs`); `privateFiles`: the JSON file of what a compiled program can read
 */
export async function setupOwnTests(name, pin) {
  const release = setupPopular(name);
  const root = join(testDependencies(), "packages", `${name}-${pin.commit.slice(0, 12)}`);
  clone(root, pin);
  const files = git(root, "ls-files").split("\n");
  const pattern = new RegExp(pin.tests);
  const testFiles = files.filter((file) => pattern.test(file)).sort();
  if (testFiles.length === 0) throw new Error(`${name} ${pin.tag} has no test file ${pin.tests}`);

  const base = join(root, pin.directory ?? "");
  addPublishedFiles(release.root, base);
  const frameworks = addFrameworks(root);

  for (const file of testFiles) writeFileSync(join(frameworks, announcementOf(file)), "");
  const isTestCode = (file) => pattern.test(file) || /(?:^|\/)(?:tests?|specs?|__tests__|__utils)\//.test(file);
  const deferred = new Map(Object.entries(pin.deferred ?? {}));
  const testCode = files.filter((path) => SCRIPT.test(extname(path)) && isTestCode(path));
  for (const file of testCode) {
    const path = join(root, file);
    const usesMocha = pin.framework === "mocha" && pattern.test(file);
    writeFileSync(
      path,
      rewriteTest(readFileSync(path, "utf8"), {
        toFrameworks: specifierFrom(path, frameworks),
        usesMocha,
        announcement: pattern.test(file) ? announcementOf(file) : undefined,
      }),
    );
  }
  for (const file of testFiles) await addMockedModules(root, file);
  const computing = testCode.filter((file) => addComputedImports(root, file));
  const privateFiles = join(frameworks, "files.json");
  const { texts, links } = filesIn(root, pin.directory ?? "");
  // A test can look for the repository itself.
  texts["/.git/HEAD"] = readFileSync(join(root, ".git/HEAD"), "utf8");
  writeFileSync(privateFiles, JSON.stringify(texts));
  if (links.length > 0) writeFileSync(join(frameworks, LINKS), linksSource(links));
  return { root, base, version: release.version, testFiles, deferred, computing, privateFiles };
}
