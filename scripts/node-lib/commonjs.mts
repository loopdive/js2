// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A CommonJS program as one script: its files unmodified, each in the function Node wraps it in, behind Node's own
 * modules (`src/node-library/`). The Prepared path has no CommonJS loader (#8573), so the program brings one.
 */
import { readFileSync } from "node:fs";
import { dirname } from "node:path";

import type { LibraryFile, Mentions } from "../../src/node-library/library-file.ts";
import type { NodeLibrary } from "./lib-source.mts";
import {
  libraryFiles,
  libraryText,
  own,
  shippedFiles,
  table,
  wholeModules,
  wrap,
} from "../../src/node-library/library-text.ts";
import { globalsOf, type NodeGlobal } from "./globals.mts";
import { checkMembers } from "./program.mts";
import type { StartupOptions } from "./startup-options.mts";

/** What a `require` names: another file of the program, or one of Node's modules. */
export type RequireTarget = { readonly file: string } | { readonly builtin: string };

/** File name to specifier to target. A specifier without a target throws when it is required. */
export type RequireGraph = ReadonlyMap<string, ReadonlyMap<string, RequireTarget>>;

const FILE_PARAMETERS = "exports, require, module, __filename, __dirname";

function fileRecord(file: string, targets: ReadonlyMap<string, RequireTarget>): string {
  const text = readFileSync(file, "utf8");
  return table([
    ["directory", JSON.stringify(dirname(file))],
    file.endsWith(".json")
      ? ["json", JSON.stringify(text)]
      : ["compiled", wrap(FILE_PARAMETERS, text.replace(/^#!.*/, ""))],
    ["resolved", JSON.stringify(Object.fromEntries(targets))],
  ]);
}

/** What the script prints before the JSON of how it ended: null, or what a program in Node would not have ended with. */
export const END = "js2: the program ended with ";

/** What the files of a CommonJS program take of Node. */
export interface NodeParts {
  readonly startup: StartupOptions;
  readonly globals: readonly NodeGlobal[];
  /** The modules that the files or the globals ask for. */
  readonly builtins: readonly string[];
  /** Whether a file has the word `name`. */
  readonly mentions: Mentions;
  /** The files of Node's `lib/` that come with the modules. */
  readonly modules: readonly LibraryFile[];
}

/** What is in the file system of a program when it starts: by name, the bytes as the characters of a string. */
export type GivenFiles = Readonly<Record<string, string>>;

const filesTable = (graph: RequireGraph): string =>
  table([...graph].map(([file, resolved]) => [file, fileRecord(file, resolved)]));

const originsOf = (globals: readonly NodeGlobal[]): string =>
  JSON.stringify(Object.fromEntries(globals.map(({ name, origin }) => [name, origin])));

const RUNNER_PARTS = ["entry", "globals"];

/** Whether the selected bindings, including indirect dependencies, need the host's secure source. */
export function needsRandomHost(library: NodeLibrary, { builtins, mentions }: NodeParts): boolean {
  if (!builtins.length) return false;
  const { bindings } = shippedFiles(library, wholeModules(builtins), mentions, RUNNER_PARTS);
  return bindings.some(({ name }) => name === "cryptography/random");
}

/**
 * An expression: the function that runs the file `main` of the CommonJS `files` in the directory `cwd` behind Node's
 * modules `builtins`, with Node's `globals`, and prints how the program ended. It runs one program.
 */
function runnerText(library: NodeLibrary, builtins: readonly string[], mentions: Mentions, cwd: string): string {
  // Node's modules bring primordials and bindings, which a program of its own files alone does without.
  const [requireBuiltin, parts] =
    builtins.length > 0
      ? [
          `(${libraryText(library, wholeModules(builtins), mentions, RUNNER_PARTS)})(gaps, ${JSON.stringify(cwd)})`,
          table([
            ["createEntry", own(library, "entry")],
            ["defineGlobals", own(library, "globals")],
          ]),
        ]
      : [wrap("id", "gaps.push(id);\nthrow new Error(id);"), "undefined"];
  return `(function () {
const gaps = [];
const textOf = (error) => {
  try {
    return String(error);
  } catch {
    return "an error without a text";
  }
};
const runMain = ${own(library, "commonjs")};
const requireBuiltin = ${requireBuiltin};
const parts = ${parts};
const onEnd = (exitCode, ...errors) => {
  const [reason = null] = [
    ...(gaps.length > 0 ? ["not provided: " + gaps.join(", ")] : []),
    ...errors.map(textOf),
    ...(exitCode ? ["exit code " + exitCode] : []),
  ];
  log(${JSON.stringify(END)} + JSON.stringify(reason));
};
let log;
return (print, files, main, globals, givenFiles, startup) => {
  log = print;
  if (parts !== undefined) requireBuiltin.library.givenFiles = givenFiles;
  runMain({ files, main, globals, requireBuiltin, parts, onEnd, startup });
};
})()`;
}

/**
 * The arguments of {@link runnerText}'s function for `main` of `graph`. The console gets a string, as an argument of
 * another kind would bring the inspection of objects. The program itself prints, since js2 keeps no output of one that
 * leaves this to its library.
 */
const programArguments = (
  graph: RequireGraph,
  main: string,
  { globals, startup }: NodeParts,
  given: GivenFiles,
): string =>
  `(line) => console.log(\`\${line}\`), ${filesTable(graph)}, ${JSON.stringify(main)}, ${originsOf(globals)}, ${JSON.stringify(given)}, ${JSON.stringify(startup)}`;

/** What the files of `graph` take of `library`; throws where one of Node's files asks js2 for what it does not know. */
export function nodePartsOf(
  library: NodeLibrary,
  graph: RequireGraph,
  startup: StartupOptions = { execArgv: [], values: {} },
): NodeParts {
  const targets = [...graph.values()].flatMap((file) => [...file.values()]);
  const sources = [...graph.keys()].filter((file) => !file.endsWith(".json")).map((file) => readFileSync(file, "utf8"));
  const globals = globalsOf(library, sources);
  const builtins = [
    ...new Set([
      ...targets.flatMap((target) => ("builtin" in target ? [target.builtin] : [])),
      ...globals.flatMap(({ modules }) => modules),
    ]),
  ];
  const words = new Set(sources.flatMap((text) => text.match(/[\w$]+/g) ?? []));
  const mentions = (name: string): boolean => words.has(name);
  const modules = libraryFiles(library, builtins, mentions);
  checkMembers(library, modules);
  return { startup, globals, builtins, mentions, modules };
}

/**
 * The script that runs `main` of `graph` in the directory `cwd` and prints how it ended. A program that asked for
 * something js2 does not provide says so there, also where it caught the error thrown then.
 */
export function commonJsProgram(
  library: NodeLibrary,
  graph: RequireGraph,
  main: string,
  cwd: string,
  parts = nodePartsOf(library, graph),
  given: GivenFiles = {},
): string {
  return `${runnerText(library, parts.builtins, parts.mentions, cwd)}(${programArguments(graph, main, parts, given)});\n`;
}

/** The global that {@link nodeLibraryScript} leaves for one program, which takes it away: Node has no such name. */
const RUNNER = "js2RunNodeProgram";

/** A script that a compiled library is made of (#8635): Node's modules `builtins`, for programs in the directory `cwd`. */
export const nodeLibraryScript = (library: NodeLibrary, builtins: readonly string[], cwd: string): string =>
  `Object.defineProperty(globalThis, "${RUNNER}", { configurable: true, value: ${runnerText(library, builtins, () => true, cwd)} });\n`;

/** The script that runs `main` of `graph` on a compiled {@link nodeLibraryScript}, which has the modules of `parts`. */
export const programOnNodeLibrary = (
  graph: RequireGraph,
  main: string,
  parts: NodeParts,
  given: GivenFiles = {},
): string =>
  `(() => {
const run = globalThis.${RUNNER};
delete globalThis.${RUNNER};
run(${programArguments(graph, main, parts, given)});
})();\n`;
