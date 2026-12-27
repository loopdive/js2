// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10103) A Python program that js2 cannot compile, as a module with CPython's interpreter in it. The compiler loads the
 * packages, stores the memory, and the module goes on from there.
 */
import { createHash } from "node:crypto";
import type { PythonCompileError } from "../../frontend/python/diagnostics.js";
import type { SourceFile } from "../../frontend/python/staged/program.js";
import { RunningInterpreter } from "./instance.js";
import { type InstalledFiles, usedPackages } from "./packages.js";

/** CPython as `scripts/cpython-interpreter/build.sh` makes it. */
export interface PythonInterpreter {
  readonly module: Uint8Array;
  /** The files of `Lib/` by their path in it. */
  readonly library: Readonly<Record<string, string>>;
}

export interface InterpretedInput {
  readonly main: SourceFile;
  /** What lies beside the program, by the path from its folder. */
  readonly beside: InstalledFiles;
  readonly installed: InstalledFiles;
}

export interface InterpretedProgram {
  readonly binary: Uint8Array;
  readonly packages: readonly string[];
  /** Files of these packages that are missing in the module, because they are machine code. */
  readonly machineCode: readonly string[];
}

/** What the compiler says of a program that it put the interpreter in: it never does that silently. */
export function interpreterReport(
  file: string,
  refusal: PythonCompileError,
  { packages, machineCode }: InterpretedProgram,
): string {
  const place = `${refusal.file ?? file}:${refusal.position.line}:${refusal.position.column}`;
  return [
    `${file} runs in Python's interpreter. js2 cannot compile it yet: ${place}: ${refusal.detail}`,
    ...(packages.length ? [`These packages run there too: ${packages.join(", ")}`] : []),
    ...machineCode.map((path) => `Missing in the program, because it is machine code: ${path}`),
  ].join("\n");
}

/** Keeps modules with loaded packages, by a key that names all that they are made of. */
export interface PackageStore {
  get(key: string): Uint8Array | undefined;
  set(key: string, module: Uint8Array): void;
}

const LIBRARY = "python/lib/python3.14/";
const PACKAGES = "packages/";
const PROGRAM = "program/";

const utf8 = new TextEncoder();
const decoder = new TextDecoder();

export async function interpretedPython(
  { main, beside, installed }: InterpretedInput,
  interpreter: PythonInterpreter,
  store?: PackageStore,
): Promise<InterpretedProgram> {
  const own = usedPackages([main.text], beside);
  const ownSources = [...own.files].filter(([path]) => path.endsWith(".py")).map(([, read]) => decoder.decode(read()));
  const { names, files, machineCode } = usedPackages([main.text, ...ownSources], installed);
  const loaded = await withPackages(files, firstImports(main.text, own.names), interpreter, store);
  const running = await RunningInterpreter.open(loaded);
  for (const [path, read] of own.files) running.addFile(PROGRAM + path, read());
  const name = PROGRAM + main.name.replace(/^.*\//, "");
  running.addFile(name, utf8.encode(main.text));
  running.setMain(`/${name}`);
  return { binary: running.stored(), packages: names, machineCode: [...own.machineCode, ...machineCode] };
}

/** The interpreter with the library, the packages and what `imports` loads of them. */
async function withPackages(
  files: InstalledFiles,
  imports: readonly string[],
  interpreter: PythonInterpreter,
  store: PackageStore | undefined,
): Promise<Uint8Array> {
  const contents = [...files].map(([path, read]) => [path, read()] as const);
  const key = store && keyOf(interpreter, contents, imports);
  const found = key && store.get(key);
  if (found) return found;
  const running = await RunningInterpreter.open(interpreter.module);
  for (const [path, text] of Object.entries(interpreter.library)) running.addFile(LIBRARY + path, utf8.encode(text));
  for (const [path, data] of contents) running.addFile(PACKAGES + path, data);
  running.start();
  running.prepare("import random, logging");
  // From the first one that needs the program's own time or raises, which the program may catch, it goes on itself.
  const failing = imports.findIndex((statement) => !running.run(statement));
  if (failing >= 0) return withPackages(files, imports.slice(0, failing), interpreter, store);
  running.prepare("import gc; gc.collect()");
  const module = running.stored();
  if (key) store.set(key, module);
  return module;
}

/**
 * The imports that the program starts with, up to the first that loads one of its own files: these can depend on the
 * time or on what the program did before.
 */
export function firstImports(text: string, own: readonly string[]): string[] {
  const statements: string[] = [];
  const body = text.replace(/^\s*(?:#.*\n\s*)*(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"[^"\n]*"|'[^'\n]*')?/, "");
  const next =
    /\s*(?:#.*\n\s*)*((?:import[ \t]+[\w., \t]+|from[ \t]+[\w.]+[ \t]+import[ \t]*(?:\([^)]*\)|\*|[\w, \t]+)))[ \t]*(?:#.*)?(?:\n|$)/y;
  for (let match = next.exec(body); match; match = next.exec(body)) {
    const statement = match[1]!.trim();
    const modules = statement.startsWith("from") ? [statement.split(/\s+/)[1]!] : statement.slice(6).split(",");
    if (modules.some((module) => module.startsWith(".") || own.includes(module.trim().replace(/[. ].*/s, "")))) break;
    if (modules[0] !== "__future__") statements.push(statement);
  }
  return statements;
}

function keyOf(
  { module, library }: PythonInterpreter,
  contents: readonly (readonly [string, Uint8Array])[],
  imports: readonly string[],
): string {
  const hash = createHash("sha256");
  const add = (part: string | Uint8Array): void => void hash.update(`${part.length}:`).update(part);
  add(module);
  add(JSON.stringify([library, imports]));
  for (const [path, data] of contents) {
    add(path);
    add(data);
  }
  return hash.digest("hex");
}
