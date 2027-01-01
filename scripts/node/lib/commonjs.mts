// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A CommonJS program as one script: its files unmodified, each in the function Node wraps it in, behind Node's own
 * modules (`src/node/library/`). The Prepared path has no CommonJS loader (#8573), so the program brings one.
 */
import { errorCodeSource, packageTypeError, type PackageFailure } from "../../../src/node/resolve/package-errors.ts";
import { FILE_PARAMETERS } from "../../../src/node/commonjs/commonjs-wrapper.ts";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

import { jsonInitializer } from "../../../src/shared/json-initializer.ts";
import { missingModule, throwRequestError, type RequestError } from "../../../src/node/commonjs/cjs-request-error.ts";
import type { LibraryFile, Mentions } from "../../../src/node/library/library-file.ts";
import type { NodeLibrary } from "./lib-source.mts";
import {
  libraryFiles,
  libraryText,
  own,
  shippedFiles,
  table,
  wholeModules,
  wrap,
} from "../../../src/node/library/library-text.ts";
import { globalsOf, type NodeGlobal } from "./globals.mts";
import { OUTPUT_MODULE, outputSetup, runnerParts } from "./output.mts";
import { checkMembers } from "./program.mts";
import type { StartupOptions } from "./startup-options.mts";

/** What a `require` names: another file of the program, or one of Node's modules. */
export type RequireTarget =
  | { readonly file: string; readonly denied?: { syntax: boolean; manifest?: string } }
  | { readonly builtin: string };

/** A path from require.resolve alone must never authorize loading a module. */
export type RequireResolution =
  | RequireTarget
  | { readonly pathOnly: string }
  | { readonly invalid: RequestError }
  | { readonly failure: PackageFailure };
export type FileOptions = {
  separateBody?: boolean;
  written?: string;
  search?: string;
  lookupPaths?: string;
  runtimeLookup?: boolean;
};
type Targets = ReadonlyMap<string, RequireResolution> & FileOptions;
export type RequireGraph = ReadonlyMap<string, Targets>;

interface ModuleFiles {
  readonly keys: ReadonlyMap<string, string>;
  readonly wrappers: ReadonlyMap<string, string>;
}

/** A literal Function body is compiled as a separate script. In a module
 * launcher that keeps CommonJS code out of the enclosing strict context.
 * Pass import helpers to the factory, leaving Node's five arguments intact. */
export function fileWrapper(text: string, separate: boolean, helpers: readonly string[] = []): string {
  const wrapper = wrap(FILE_PARAMETERS, text.replace(/^#!.*/, ""));
  if (!separate) return wrapper;
  const parameters = helpers.join(",");
  return `Function(${JSON.stringify(parameters)},${JSON.stringify("return " + wrapper)})(${parameters})`;
}

function contentsOf(file: string, targets: Targets, modules?: ModuleFiles): [string, string][] {
  const wrapper = modules?.wrappers.get(file);
  if (modules?.keys.has(file)) {
    const url: [string, string] = ["url", JSON.stringify(pathToFileURL(file).href)];
    return wrapper ? [url, ["compiled", wrapper]] : [url];
  }
  if (!file.endsWith(".json"))
    return [["compiled", wrapper ?? fileWrapper(readFileSync(file, "utf8"), !!targets.separateBody)]];
  const text = readFileSync(file, "utf8");
  // Initialize only on load. A retry or cache eviction must get a fresh object or SyntaxError.
  const { helpers, value } = jsonInitializer(text, file);
  const factory = wrap("", `return ${value};`);
  return [["json", helpers ? `(function(){${helpers}return ${factory};})()` : factory]];
}

/** Missing export targets carry a path, but use Error's ordinary toString. */
function packageRejection({ code, message, path }: PackageFailure): string {
  const kind = packageTypeError(code) ? "TypeError" : "Error";
  return `{invalid:"package", fail() {
    const code = ${JSON.stringify(code)};
    const error = new ${kind}(${JSON.stringify(message)});
    ${path ? `error.path = ${JSON.stringify(path)};` : ""}
    ${code === "MODULE_NOT_FOUND" ? "error.code = code;" : errorCodeSource}
    throw error;
  }}`;
}

function fileRecord(file: string, targets: Targets, modules?: ModuleFiles): string {
  // Computed keys keep even "__proto__" a specifier. No inherited property can authorize a load.
  const entries = [...targets].map(([name, target]) => {
    const key = `[${JSON.stringify(name)}]`;
    if ("failure" in target) return `${key}:${packageRejection(target.failure)}`;
    if (!("invalid" in target)) return `${key}:${JSON.stringify(target)}`;
    const fail = target.invalid.code === "MODULE_NOT_FOUND" ? "" : `, fail() { ${throwRequestError(target.invalid)} }`;
    return `${key}:{invalid:true${fail}}`;
  });
  return table([
    ["directory", JSON.stringify(dirname(file))],
    ...contentsOf(file, targets, modules),
    ...(modules ? [["imports", "true"] as [string, string]] : []),
    ...(targets.runtimeLookup ? [["runtimeLookup", "true"] as [string, string]] : []),
    ...(["search", "lookupPaths", "written"] as const).flatMap((key): [string, string][] =>
      targets[key] ? [[key, targets[key]]] : [],
    ),
    ["resolved", `{ __proto__: null, ${entries.join(",")} }`],
  ]);
}

/** What the script prints before the JSON of how it ended: null, or what a program in Node would not have ended with. */
export const END = "js2: the program ended with ";

/** What the files of a CommonJS program take of Node. */
export interface NodeParts {
  /** The per-program context module. It cannot be shared across programs. */
  readonly vm?: string;
  readonly startup: StartupOptions;
  /** Physical memory in bytes where the launcher knows the execution machine. */
  readonly totalMemory?: number;
  /** The command line retains a symlink through which Node was invoked. */
  readonly argv1?: string;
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

const filesTable = (graph: RequireGraph, modules?: ModuleFiles): string =>
  table([...graph].map(([file, resolved]) => [file, fileRecord(file, resolved, modules)]));

const originsOf = (globals: readonly NodeGlobal[]): string =>
  JSON.stringify(Object.fromEntries(globals.map(({ name, origin }) => [name, origin])));

/** Whether the selected bindings, including indirect dependencies, need the host's secure source. */
export function needsRandomHost(library: NodeLibrary, { builtins, mentions }: NodeParts): boolean {
  if (!builtins.length) return false;
  const { bindings } = shippedFiles(library, wholeModules(builtins), mentions, runnerParts(builtins));
  return bindings.some(({ name }) => name === "cryptography/random");
}

/**
 * An expression: the function that runs the file `main` of the CommonJS `files` in the directory `cwd` behind Node's
 * modules `builtins`, with Node's `globals`, and prints how the program ended. It runs one program.
 */
function runnerText(
  library: NodeLibrary,
  builtins: readonly string[],
  mentions: Mentions,
  cwd: string,
  vm?: string,
): string {
  // The vm module is an import of the generated launcher, outside the user's wrapper.
  const context =
    vm && builtins.length > 0 ? `requireBuiltin.library.modules.vm = { loaded: true, exports: ${vm} };\n` : "";
  // Node's modules bring primordials and bindings, which a program of its own files alone does without.
  const [requireBuiltin, parts] =
    builtins.length > 0
      ? [
          `(${libraryText(library, wholeModules(builtins), mentions, runnerParts(builtins))})(gaps, ${JSON.stringify(cwd)})`,
          table([
            ["createEntry", own(library, "entry")],
            ["requireTrace", own(library, "require-trace")],
            ["defineGlobals", own(library, "globals")],
            ["printed", own(library, "printed")],
          ]),
        ]
      : [
          wrap("id", (vm ? `if (id === "vm") return ${vm};\n` : "") + "gaps.push(id);\nthrow new Error(id);"),
          "undefined",
        ];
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
const loader = ${own(library, "commonjs-load")};
const notFound = ${missingModule("parents ? parents.get(cursor) : cursor.parent")};
const requireBuiltin = ${requireBuiltin};
${context}const parts = ${parts};
const onEnd = (exitCode, ...errors) => {
  const reason = gaps.length ? "not provided: " + gaps.join(", ")
    : errors.length ? textOf(errors[0]) : exitCode ? "exit code " + exitCode : null;
  flush?.();
  log(${JSON.stringify(END)} + JSON.stringify(reason));
};
let log;
let flush;
return (print, files, main, globals, givenFiles, startup, totalMemory, argv1, streams, traceRequests) => {
  log = print;
  if (parts !== undefined) {
    requireBuiltin.library.givenFiles = givenFiles;
    requireBuiltin.library.totalMemory = totalMemory;
    if (!streams) flush = parts.printed(requireBuiltin, print);
    ${outputSetup(library, builtins)}
  }
  return runMain({ loader, files, main, globals, requireBuiltin, parts, onEnd, startup, argv1, notFound, traceRequests });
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
  { globals, startup, totalMemory, argv1, builtins }: NodeParts,
  given: GivenFiles,
  modules?: ModuleFiles,
): string =>
  [
    "(line) => console.log(`${line}`)",
    filesTable(graph, modules),
    JSON.stringify(main),
    originsOf(globals),
    JSON.stringify(given),
    JSON.stringify(startup),
    String(totalMemory),
    JSON.stringify(argv1 ?? main),
    String(builtins.includes(OUTPUT_MODULE)),
    // The shared library can contain modules that this program never requested.
    ...(builtins.includes("diagnostics_channel") ? ["true"] : []),
  ].join(", ");

/** What the files of `graph` take of `library`; throws where one of Node's files asks js2 for what it does not know. */
export function nodePartsOf(
  library: NodeLibrary,
  graph: RequireGraph,
  startup: StartupOptions = { execArgv: [], values: {} },
  imports: Iterable<string> = [],
  vm?: string,
  sources = [...graph.keys()].filter((file) => !file.endsWith(".json")).map((file) => readFileSync(file, "utf8")),
): NodeParts {
  const targets = [...graph.values()].flatMap((file) => [...file.values()]);
  const globals = globalsOf(library, sources);
  const builtins = [
    ...new Set([
      ...imports,
      ...targets.flatMap((target) => ("builtin" in target && !(vm && target.builtin === "vm") ? [target.builtin] : [])),
      ...globals.flatMap(({ modules }) => modules),
    ]),
  ];
  const words = new Set(sources.flatMap((text) => text.match(/[\w$]+/g) ?? []));
  const mentions = (name: string): boolean => words.has(name);
  if ((mentions("stdout") || mentions("stderr") || builtins.includes("test")) && library.file(OUTPUT_MODULE, true)) {
    if (!builtins.includes(OUTPUT_MODULE)) builtins.push(OUTPUT_MODULE);
    if (!builtins.includes("timers") && library.file("timers")) builtins.push("timers");
  }
  const modules = libraryFiles(library, builtins, mentions);
  checkMembers(library, modules);
  return { startup, globals, builtins, mentions, modules, vm };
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
  let vm = parts.vm && "__js2wasm_node_vm";
  while (vm && parts.mentions(vm)) vm += "_";
  const imported = vm ? `import ${vm} from "node:vm";\n` : "";
  return `${imported}${runnerText(library, parts.builtins, parts.mentions, cwd, vm)}(${programArguments(graph, main, parts, given)});\n`;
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
  modules?: ModuleFiles,
): string =>
  `(() => {
const run = globalThis.${RUNNER};
delete globalThis.${RUNNER};
return run(${programArguments(graph, main, parts, given, modules)});
})();\n`;
