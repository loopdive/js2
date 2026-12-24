// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles a program to one module in which every box has a memory, tables, globals and built-ins of its own. A box is
 * one file, or a group of files such as a package.
 *
 * Boxes are compiled one by one and never see each other's code. What they import becomes a call through the channel.
 * The check runs on the bytes that are returned, so neither the compiler nor the optimizer has to be trusted.
 */

import { checkContainment, importMarkedFunctions, link, type ContainedModule } from "../link/index.js";
import type { ModuleLayout } from "../link/layout.js";
import { CHANNEL_FUNCTIONS, channelModule } from "./channel.js";
import { codecSource, gateSource, placeholders, usesBytes } from "./membrane.js";
import { moduleGraph, type Box } from "./module-graph.js";
import { relativePath, type ImportedName } from "./parse-file.js";

export { packageOf } from "./packages.js";

/** Files may not have names that start like this. */
const RESERVED = "js2-isolate/";
const CHANNEL = `${RESERVED}channel`;
const GATES = `${RESERVED}gates.ts`;
const CODEC = `${RESERVED}codec.js`;
const ENTRY = `${RESERVED}entry.ts`;

/** What a module shows to the others or to the host. The rest of its exports only served the compiler. */
const PUBLIC = /^(export\d+|host(Begin|Put|Take))$/;

export interface IsolateOptions {
  /** Names the box of a file. Without it, every file has its own. `packageOf` gives every npm package its own. */
  boxOf?: (file: string) => string;
  /** Compiles the files of one box and the generated ones around it to a linear module without imports. */
  compile: (files: Record<string, string>, entry: string) => Promise<Uint8Array>;
  /** Runs on each box alone, before the boxes are joined. */
  optimize?: (binary: Uint8Array) => Promise<Uint8Array>;
}

export interface IsolatedProgram {
  binary: Uint8Array;
  modules: IsolatedModule[];
}

export interface IsolatedModule extends ContainedModule {
  size: number;
  files: string[];
  /** The functions of other boxes it can call, by file and name. */
  calls: ImportedName[];
}

export async function compileIsolated(
  files: Readonly<Record<string, string>>,
  entry: string,
  { boxOf = (file) => file, compile, optimize = async (binary) => binary }: IsolateOptions,
): Promise<IsolatedProgram> {
  const boxes = moduleGraph(files, entry, boxOf);
  const reserved = boxes
    .flatMap(({ name, files }) => [name, ...files.keys()])
    .find((name) => name.startsWith(RESERVED));
  if (reserved) throw new Error(`Cannot isolate ${reserved}: the name is reserved`);
  const withBytes = boxes.some(({ files }) => [...files.values()].some(usesBytes));
  const main = boxOf(entry);
  const program = new Map(boxes.map((box) => [box.name, box]));
  /** The function that serves an import, by the module it is in and its name there. */
  const serving = ({ file, name }: ImportedName) => {
    const box = program.get(boxOf(file))!;
    const index = box.exports.findIndex((exported) => exported.file === file && exported.name === name);
    return { module: box.name, name: `export${index}` };
  };

  const compiled = await Promise.all(
    boxes.map(async (box) => {
      const sources = boxSources(box, serving, program, withBytes, box.name === main);
      const [begin, put, take, ...calls] = placeholders(box.imports.length);
      const imports = [
        ...[begin!, put!, take!].map(({ name, marker }) => ({ module: CHANNEL, name, marker })),
        ...calls.map(({ marker }, i) => ({ ...serving(box.imports[i]!), marker })),
      ];
      const binary = await compile(sources, ENTRY);
      const linkable = importMarkedFunctions(box.name, binary, imports, (exported) => PUBLIC.test(exported));
      return [box.name, await optimize(linkable)] as const;
    }),
  );
  const objects = new Map([[CHANNEL, channelModule()], ...compiled]);

  const linked = link(objects, { entry: main, validateIsolation: false });
  if (!linked.success) throw new Error(linked.errors.map(({ message }) => message).join("\n"));
  const modules = linked.layout.map((layout) => contain(layout, program.get(layout.name), serving, objects));
  const violations = checkContainment(linked.binary, modules, main);
  if (violations.length > 0) {
    const list = violations.map(({ module, where, target }) => `${module}: ${where} names ${target}`);
    throw new Error(`The boxes are not isolated:\n${list.join("\n")}`);
  }
  return { binary: linked.binary, modules };
}

type Serving = (imported: ImportedName) => { module: string; name: string };

/**
 * What a module may call, taken from the imports in its source. A module that imports anything else after compiling and
 * optimizing fails the check. The channel is no box and may call nothing.
 */
function contain(
  { name, owned, imports }: ModuleLayout,
  box: Box | undefined,
  serving: Serving,
  objects: ReadonlyMap<string, Uint8Array>,
): IsolatedModule {
  const calls = box?.imports ?? [];
  const allowed = [
    ...(box ? Object.keys(CHANNEL_FUNCTIONS).map((fn) => ({ module: CHANNEL, name: fn })) : []),
    ...calls.map(serving),
  ];
  const mayCall = imports
    .filter(({ module, name, target }) => {
      return target.space === "function" && allowed.some((entry) => entry.module === module && entry.name === name);
    })
    .map(({ target }) => target.index);
  return { name, owned, mayCall, calls, files: [...(box?.files.keys() ?? [])], size: objects.get(name)!.length };
}

/** The sources a box is compiled with: its files, a stand-in for each file it imports, the membrane and the entry. */
function boxSources(
  box: Box,
  serving: Serving,
  program: ReadonlyMap<string, Box>,
  withBytes: boolean,
  isMain: boolean,
): Record<string, string> {
  const sources: Record<string, string> = {
    ...Object.fromEntries(box.files),
    [GATES]: gateSource(box.imports.length),
    [CODEC]: codecSource("./gates.ts", withBytes),
    [ENTRY]: entrySource(box, isMain),
  };
  const isFunction = (imported: ImportedName) => {
    const { module, name } = serving(imported);
    return program.get(module)!.exports[Number(name.slice("export".length))]!.kind !== "value";
  };
  for (const file of new Set(box.imports.map((entry) => entry.file))) {
    sources[file] = standInSource(file, box.imports, isFunction);
  }
  return sources;
}

function standInSource(
  target: string,
  imports: readonly ImportedName[],
  isFunction: (imported: ImportedName) => boolean,
): string {
  const calls = imports.flatMap((imported, index) => (imported.file === target ? [{ imported, index }] : []));
  const exported = calls.map(({ imported, index }) => {
    const { name } = imported;
    const isDefault = name === "default";
    if (isFunction(imported)) {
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
  return `import { begin, ${calls.map(({ index }) => `call${index}`).join(", ")} } from "${relativePath(target, GATES)}";
import { encode, outcome, putListHeader } from "${relativePath(target, CODEC)}";
${exported.join("\n")}
`;
}

function entrySource({ files, exports }: Box, isMain: boolean): string {
  const entries = exports.map(({ kind }, i) => {
    const takeArguments = kind === "value" ? "" : "const args = decode();";
    return `export function export${i}(): void {
  try {
    ${takeArguments}
    succeed(${kind === "value" ? `value${i}` : callSource(`value${i}`, kind.parameters)});
  } catch (error) { fail(error); }
}`;
  });
  const imports = exports.map(({ file, name }, i) => {
    return `import { ${name} as value${i} } from "${relativePath(ENTRY, file)}";`;
  });
  // The host speaks to the program the same way the boxes speak to each other.
  const host = `export function hostBegin(): void { begin(); }
export function hostPut(value: number): void { put(value); }
export function hostTake(): number { return take(); }`;
  return `${imports.join("\n") || `import "${relativePath(ENTRY, [...files.keys()][0]!)}";`}
import { begin, openGate, put, take } from "./gates.ts";
import { decode, fail, succeed } from "./codec.js";
export function open(value: number): void { openGate(value); }
${entries.join("\n")}
${isMain ? host : ""}
`;
}

/** A Prepared program cannot spread a list whose length only run time knows, so every length has its own call. */
function callSource(callee: string, parameters: number): string {
  const call = (count: number) => `${callee}(${Array.from({ length: count }, (_, i) => `args[${i}]`).join(", ")})`;
  const shorter = Array.from({ length: parameters }, (_, count) => `args.length === ${count} ? ${call(count)} : `);
  return shorter.join("") + call(parameters);
}
