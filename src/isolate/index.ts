// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles a program to one module in which every file has a memory, tables, globals and built-ins of its own.
 *
 * Files are compiled one by one and never see each other's code. What they import becomes a call through the channel.
 * The check runs on the bytes that are returned, so neither the compiler nor the optimizer has to be trusted.
 */

import { checkContainment, importMarkedFunctions, link, type ContainedModule } from "../link/index.js";
import type { ModuleLayout } from "../link/layout.js";
import { CHANNEL_FUNCTIONS, channelModule } from "./channel.js";
import { codecSource, gateSource, placeholders } from "./membrane.js";
import { moduleGraph, relativePath, type ImportedName, type IsolatedFile } from "./module-graph.js";

/** Files may not have names that start like this. */
const RESERVED = "js2-isolate/";
const CHANNEL = `${RESERVED}channel`;
const GATES = `${RESERVED}gates.ts`;
const CODEC = `${RESERVED}codec.js`;
const ENTRY = `${RESERVED}entry.ts`;

/** What a module shows to the others or to the host. The rest of its exports only served the compiler. */
const PUBLIC = /^(export\d+|host(Begin|Put|Take))$/;

export interface IsolateOptions {
  /** Compiles one file and the generated ones around it to a linear module without imports. */
  compile: (files: Record<string, string>, entry: string) => Promise<Uint8Array>;
  /** Runs on each file alone, before the files are joined. */
  optimize?: (binary: Uint8Array) => Promise<Uint8Array>;
}

export interface IsolatedProgram {
  binary: Uint8Array;
  modules: IsolatedModule[];
}

export interface IsolatedModule extends ContainedModule {
  size: number;
  /** The functions of other files it can call, by file and name. */
  calls: ImportedName[];
}

export async function compileIsolated(
  files: Readonly<Record<string, string>>,
  entry: string,
  { compile, optimize = async (binary) => binary }: IsolateOptions,
): Promise<IsolatedProgram> {
  const graph = moduleGraph(files, entry);
  const reserved = graph.find(({ file }) => file.startsWith(RESERVED));
  if (reserved) throw new Error(`Cannot isolate ${reserved.file}: the name is reserved`);
  const byFile = new Map(graph.map((file) => [file.file, file]));
  const objects = new Map([[CHANNEL, channelModule()]]);
  await Promise.all(
    graph.map(async (file) => {
      const compiled = await compile(compartmentSources(file, byFile, file.file === entry), ENTRY);
      const [begin, put, take, ...calls] = placeholders(file.imports.length);
      const imports = [
        ...[begin!, put!, take!].map(({ name, marker }) => ({ module: CHANNEL, name, marker })),
        ...calls.map(({ marker }, i) => {
          const { file: module, name } = file.imports[i]!;
          return { module, name: entryName(byFile.get(module)!, name), marker };
        }),
      ];
      return [
        file.file,
        await optimize(importMarkedFunctions(file.file, compiled, imports, (exported) => PUBLIC.test(exported))),
      ] as const;
    }),
  ).then((compiled) => compiled.forEach(([file, binary]) => objects.set(file, binary)));

  const linked = link(objects, { entry, validateIsolation: false });
  if (!linked.success) throw new Error(linked.errors.map(({ message }) => message).join("\n"));
  const modules = contain(graph, byFile, linked.layout, objects);
  const violations = checkContainment(linked.binary, modules, entry);
  if (violations.length > 0) {
    const list = violations.map(({ module, where, target }) => `${module}: ${where} names ${target}`);
    throw new Error(`The files are not isolated:\n${list.join("\n")}`);
  }
  return { binary: linked.binary, modules };
}

/**
 * What each module may call, taken from the imports in its source. A module that imports anything else after compiling
 * and optimizing fails the check.
 */
function contain(
  graph: IsolatedFile[],
  byFile: ReadonlyMap<string, IsolatedFile>,
  layouts: ModuleLayout[],
  objects: ReadonlyMap<string, Uint8Array>,
): IsolatedModule[] {
  return layouts.map(({ name, owned, imports }) => {
    const calls = byFile.get(name)?.imports ?? [];
    const allowed = new Set([
      ...(name === CHANNEL ? [] : Object.keys(CHANNEL_FUNCTIONS).map((fn) => `${CHANNEL} ${fn}`)),
      ...calls.map((call) => `${call.file} ${entryName(byFile.get(call.file)!, call.name)}`),
    ]);
    const mayCall = imports
      .filter((entry) => allowed.has(`${entry.module} ${entry.name}`) && entry.target.space === "function")
      .map(({ target }) => target.index);
    return { name, owned, mayCall, calls, size: objects.get(name)!.length };
  });
}

/** The exported function that serves the export `name` of `file` to other modules. */
function entryName(file: IsolatedFile, name: string): string {
  const index = [...file.exports.keys()].indexOf(name);
  if (index < 0) throw new Error(`${file.file} has no export ${name}`);
  return `export${index}`;
}

/** The sources one file is compiled with: itself, a stand-in for each file it imports, the membrane and the entry. */
function compartmentSources(
  file: IsolatedFile,
  byFile: ReadonlyMap<string, IsolatedFile>,
  isEntry: boolean,
): Record<string, string> {
  const sources: Record<string, string> = {
    [file.file]: file.source,
    [GATES]: gateSource(file.imports.length),
    [CODEC]: codecSource("./gates.ts"),
    [ENTRY]: entrySource(file, isEntry),
  };
  for (const imported of new Set(file.imports.map((entry) => entry.file))) {
    sources[imported] = standInSource(byFile.get(imported)!, file.imports);
  }
  return sources;
}

function standInSource(target: IsolatedFile, imports: readonly ImportedName[]): string {
  const calls = imports.flatMap(({ file, name }, index) => (file === target.file ? [{ name, index }] : []));
  const exported = calls.map(({ name, index }) => {
    const isDefault = name === "default";
    if (target.exports.get(name) !== "value") {
      return `export ${isDefault ? `default function call${index}WithArguments` : `function ${name}`}() {
  begin();
  putListHeader(+arguments.length);
  for (let i = 0; i < arguments.length; i++) encode(arguments[i]);
  call${index}();
  return outcome();
}`;
    }
    return `begin();
call${index}();
export ${isDefault ? "default" : `const ${name} =`} outcome();`;
  });
  return `import { begin, ${calls.map(({ index }) => `call${index}`).join(", ")} } from "${relativePath(target.file, GATES)}";
import { encode, outcome, putListHeader } from "${relativePath(target.file, CODEC)}";
${exported.join("\n")}
`;
}

function entrySource(file: IsolatedFile, isEntry: boolean): string {
  const names = [...file.exports];
  const entries = names.map(([, kind], i) => {
    const takeArguments = kind === "value" ? "" : "const args = decode();";
    return `export function export${i}(): void {
  try {
    ${takeArguments}
    succeed(${kind === "value" ? `value${i}` : callSource(`value${i}`, kind.parameters)});
  } catch (error) { fail(error); }
}`;
  });
  // The host speaks to the entry the same way the files speak to each other.
  const host = `export function hostBegin(): void { begin(); }
export function hostPut(value: number): void { put(value); }
export function hostTake(): number { return take(); }`;
  return `import { ${names.map(([name], i) => `${name} as value${i}`).join(", ")} } from "${relativePath(ENTRY, file.file)}";
import { begin, openGate, put, take } from "./gates.ts";
import { decode, fail, succeed } from "./codec.js";
export function open(value: number): void { openGate(value); }
${entries.join("\n")}
${isEntry ? host : ""}
`;
}

/** A Prepared program cannot spread a list whose length only run time knows, so every length has its own call. */
function callSource(callee: string, parameters: number): string {
  const call = (count: number) => `${callee}(${Array.from({ length: count }, (_, i) => `args[${i}]`).join(", ")})`;
  const shorter = Array.from({ length: parameters }, (_, count) => `args.length === ${count} ? ${call(count)} : `);
  return shorter.join("") + call(parameters);
}
