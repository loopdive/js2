// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The program of one row of the corpus, in Node and on js2: a function that gives the text of one call's result. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { type TypedEntryExport, typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { ModuleResolver } from "../../src/index.ts";
import { resolveCjsLoaderGraph } from "../../src/resolve/cjs-loader-graph.ts";
import { PACKAGES } from "./packages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Where the pinned packages are installed. */
export const INSTALL = resolve(HERE, "../../.tmp/npm-corpus");
export const LOCK = join(HERE, "package-lock.json");

type CorpusRow = readonly [name: string, clause: string, calls: readonly string[], specifier?: string];
const ROWS = new Map((PACKAGES as unknown as readonly CorpusRow[]).map((row) => [row[0], row]));

export const packageNames = (): string[] => [...ROWS.keys()];

/** The pinned version of `name`. */
export const corpusVersion = (name: string): string =>
  JSON.parse(readFileSync(join(HERE, "package.json"), "utf8")).dependencies[name];

/** The pinned version of `name` and how many calls its row has. */
export const corpusFacts = (name: string): { version: string; total: number } => ({
  version: corpusVersion(name),
  total: ROWS.get(name)![2].length,
});

/** What is wrong with the installed packages, if anything. */
export function installProblem(): string | undefined {
  const installed = join(INSTALL, "package-lock.json");
  const current =
    existsSync(join(INSTALL, "node_modules")) &&
    existsSync(installed) &&
    readFileSync(installed, "utf8") === readFileSync(LOCK, "utf8");
  return current ? undefined : `the packages of ${LOCK} are not installed in ${INSTALL}`;
}

/** What the program of a row exports, besides `textOf` for Node. */
export const CORPUS_EXPORTS: readonly TypedEntryExport[] = [
  { name: "prepare", arity: 1 },
  { name: "at", arity: 1 },
];

/** The calls of `name`, and the file of its program, which exports `textOf(index)` for them. */
export function writeProgram(name: string): { calls: readonly string[]; path: string } {
  const [, clause, calls, specifier = name] = ROWS.get(name)!;
  const path = join(INSTALL, `corpus-${name.replaceAll("/", "__")}.mjs`);
  const functions = calls.map((call, index) => `function call${index}() { return ${call}; }`);
  const arms = calls.map((_, index) => `  if (index === ${index}) return String(JSON.stringify(call${index}()));`);
  writeFileSync(
    path,
    `import ${clause} from ${JSON.stringify(specifier)};
${functions.join("\n")}
export function textOf(index) {
${arms.join("\n")}
}
let text = "";
export function prepare(index) { text = textOf(index); return text.length; }
export function at(index) { return text.charCodeAt(index); }
`,
  );
  return { calls, path };
}

/** The text Node gives for each call; one that throws is a mistake in the corpus. */
export function expectedTexts(path: string, calls: readonly string[]): string[] {
  const script = `const m = await import(${JSON.stringify(pathToFileURL(path).href)});
process.stdout.write(JSON.stringify(Array.from({ length: ${calls.length} }, (_, index) => m.textOf(index))));`;
  const options = { cwd: INSTALL, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] } as const;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], options));
}

/** The module graph of the program at `path`, behind a typed entry with its numeric `exports`. */
export function compileInput(path: string, exports: readonly TypedEntryExport[]) {
  const resolver = new ModuleResolver(INSTALL, { allowJs: true, target: "standalone" });
  const entry = resolver.canonicalize(path);
  const { files, fileKeys, projectResolutions } = resolveCjsLoaderGraph(entry, dirname(entry), resolver);
  const [unresolved] = resolver.getDiagnostics();
  if (unresolved) throw new Error(`${unresolved.file}:${unresolved.line}: ${unresolved.message}`);
  const key = fileKeys.get(entry)!;
  const typed = typedEntryProgram(files[key]!, exports, key);
  return { files: { ...files, ...typed.files }, entry: typed.entry, projectResolutions };
}
