// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles a program to one module in which every box has a memory, tables, globals and built-ins of its own. A box is
 * one file, or a group of files such as a package.
 *
 * Boxes are compiled one by one and never see each other's code. What they import becomes a call through the channel.
 * The check runs on the bytes that are returned, so a mistake of the compiler or the optimizer stays inside its box.
 */

import { checkContainment, importMarkedFunctions, link, type ContainedModule } from "../link/index.js";
import type { ModuleLayout } from "../link/layout.js";
import { BRIDGE, bridged, bridgeModule, type BridgedFunction } from "./bridge.js";
import { CHANNEL_FUNCTIONS, channelModule } from "./channel.js";
import { codecSource, gateSource, placeholders, usesBytes } from "./membrane.js";
import { moduleGraph, type Box, type Export } from "./module-graph.js";
import { relativePath, type FunctionKind, type ImportedName } from "./parse-file.js";

export { packageOf } from "./packages.js";

/** Files may not have names that start like this. */
const RESERVED = "js2-isolate/";
const CHANNEL = `${RESERVED}channel`;
const GATES = `${RESERVED}gates.ts`;
const CODEC = `${RESERVED}codec.js`;
const ENTRY = `${RESERVED}entry.ts`;

/** What a module shows to the others or to the host. The rest of its exports only served the compiler. */
const PUBLIC = /^(export\d+|host(Begin|Put|End|Take))$/;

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
  /** The same program before it is joined, for a host that keeps every box a module of its own. */
  parts: IsolatedPart[];
}

/** A module to instantiate behind those it imports from. The last one is the box with the entry file. */
export interface IsolatedPart {
  /** The module name under which others import what it exports. */
  name: string;
  binary: Uint8Array;
  /** All that a host may give it. What the binary asks for does not count: its code can be hostile. */
  imports: readonly BridgedFunction[];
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
  const serving: Serving = ({ file, name }) => {
    const box = program.get(boxOf(file))!;
    const index = box.exports.findIndex((exported) => exported.file === file && exported.name === name);
    return { module: box.name, name: `export${index}`, kind: box.exports[index]!.kind };
  };

  const compiled = await Promise.all(
    boxes.map(async (box) => {
      const sources = boxSources(box, serving, withBytes, box.name === main);
      const [begin, put, end, take, ...calls] = placeholders(box.imports.length);
      const imports = [
        ...[begin!, put!, end!, take!].map(({ name, marker }) => ({ module: CHANNEL, name, marker })),
        ...calls.map(({ marker }, i) => ({ ...bridged(serving(box.imports[i]!)), marker })),
      ];
      const binary = await compile(sources, ENTRY);
      const linkable = importMarkedFunctions(box.name, binary, imports, (exported) => PUBLIC.test(exported));
      return [box.name, await optimize(linkable)] as const;
    }),
  );
  const served = boxes.flatMap(({ imports }) => imports.map(serving));
  const channel = channelModule();
  const objects = new Map([[CHANNEL, channel], [BRIDGE, bridgeModule(unique(served))], ...compiled]);

  const linked = link(objects, { entry: main, validateIsolation: false });
  if (!linked.success) throw new Error(linked.errors.map(({ message }) => message).join("\n"));
  const layouts = new Map(linked.layout.map((layout) => [layout.name, layout]));
  const allowed = ({ imports }: Box) => [...CHANNEL_CALLS, ...imports.map(serving).map(bridged)];
  const modules = linked.layout.map((layout) => {
    const box = program.get(layout.name);
    const mayCall = box ? allowed(box) : layout.name === BRIDGE ? served : [];
    return contain(layout, box, mayCall, layouts, objects);
  });
  const violations = checkContainment(linked.binary, modules, main);
  if (violations.length > 0) {
    const list = violations.map(({ module, where, target }) => `${module}: ${where} names ${target}`);
    throw new Error(`The boxes are not isolated:\n${list.join("\n")}`);
  }
  const parts = boxes.flatMap((box): IsolatedPart[] => {
    const own = { name: box.name, binary: objects.get(box.name)!, imports: allowed(box) };
    const calledHere = unique(served.filter(({ module }) => module === box.name));
    // One bridge for each box: a bridge for all could only start behind the boxes that import it.
    return calledHere.length === 0
      ? [own]
      : [own, { name: BRIDGE, binary: bridgeModule(calledHere), imports: calledHere }];
  });
  return {
    binary: linked.binary,
    modules,
    parts: [{ name: CHANNEL, binary: channel, imports: [] }, ...parts],
  };
}

/** The function that serves an import, by the module it is in and its name there. */
type Serving = (imported: ImportedName) => BridgedFunction & { kind: Export["kind"] };

const CHANNEL_CALLS = Object.keys(CHANNEL_FUNCTIONS).map((name): BridgedFunction => ({ module: CHANNEL, name }));

const unique = (functions: BridgedFunction[]): BridgedFunction[] => [
  ...new Map(functions.map((entry) => [bridged(entry).name, entry])).values(),
];

/**
 * What a module may call: the `allowed` functions, looked up in the modules that own them. Where its own imports lead
 * after compiling and optimizing does not matter here; the check compares the two.
 */
function contain(
  { name, owned, start }: ModuleLayout,
  box: Box | undefined,
  allowed: readonly BridgedFunction[],
  layouts: ReadonlyMap<string, ModuleLayout>,
  objects: ReadonlyMap<string, Uint8Array>,
): IsolatedModule {
  const mayCall = allowed.map(({ module, name: exported }) => {
    const { exports, owned } = layouts.get(module)!;
    const index = exports.get(exported);
    const { first, count } = owned.function;
    if (index === undefined || index < first || index >= first + count) {
      throw new Error(`The boxes are not isolated:\n${module}: ${exported} is no function of its own`);
    }
    return index;
  });
  return {
    name,
    owned,
    start,
    mayCall,
    calls: box?.imports ?? [],
    files: [...(box?.files.keys() ?? [])],
    size: objects.get(name)!.length,
  };
}

/** The sources a box is compiled with: its files, a stand-in for each file it imports, the membrane and the entry. */
function boxSources(box: Box, serving: Serving, withBytes: boolean, isMain: boolean): Record<string, string> {
  const sources: Record<string, string> = {
    ...Object.fromEntries(box.files),
    [GATES]: gateSource(box.imports.length),
    [CODEC]: codecSource("./gates.ts", withBytes),
    [ENTRY]: entrySource(box, isMain),
  };
  for (const file of new Set(box.imports.map((entry) => entry.file))) {
    sources[file] = standInSource(file, box.imports, serving);
  }
  return sources;
}

function standInSource(target: string, imports: readonly ImportedName[], serving: Serving): string {
  const calls = imports.flatMap((imported, index) => (imported.file === target ? [{ imported, index }] : []));
  const exported = calls.map(({ imported, index }) => {
    const { name } = imported;
    const isDefault = name === "default";
    if (serving(imported).kind !== "value") {
      return `export ${isDefault ? `default function call${index}WithArguments` : `function ${name}`}() {
  const message = [7, +arguments.length];
  for (let i = 0; i < arguments.length; i++) encode(message, arguments[i]);
  send(message);
  call${index}();
  return outcome();
}`;
    }
    return `send([7, 0]);
call${index}();
export ${isDefault ? "default" : `const ${name} =`} outcome();`;
  });
  return `import { ${calls.map(({ index }) => `call${index}`).join(", ")} } from ${pathFrom(target, GATES)};
import { encode, outcome, send } from ${pathFrom(target, CODEC)};
${exported.join("\n")}
`;
}

function entrySource({ files, exports }: Box, isMain: boolean): string {
  const entries = exports.map(({ kind }, i) => {
    const takeArguments = "const args = received();";
    // Dropping the rest silently would change what a function with any number of parameters does.
    const refuseMore =
      kind !== "value" && kind.isVariadic
        ? `if (args.length > ${kind.parameters}) throw new RangeError("Too many arguments for an isolated module");`
        : "";
    return `export function export${i}(): void {
  try {
    ${takeArguments}
    ${refuseMore}
    succeed(${kind === "value" ? `value${i}` : callSource(`value${i}`, kind)});
  } catch (error) { fail(error); }
}`;
  });
  const imports = exports.map(({ file, name }, i) => {
    return `import { ${name} as value${i} } from ${pathFrom(ENTRY, file)};`;
  });
  // The host speaks to the program the same way the boxes speak to each other.
  const host = `export function hostBegin(): void { begin(); }
export function hostPut(value: number): void { put(value); }
export function hostEnd(): void { end(); }
export function hostTake(): number { return take(); }`;
  // First, so that the codec is set up before the files run. They can still replace built-ins that it calls later.
  return `import { fail, received, succeed } from "./codec.js";
${imports.join("\n") || `import ${pathFrom(ENTRY, [...files.keys()][0]!)};`}
import { begin, end, openGate, put, take } from "./gates.ts";
export function open(value: number): void { openGate(value); }
${entries.join("\n")}
${isMain ? host : ""}
`;
}

/** The path as a string literal: a file can have any name. */
const pathFrom = (from: string, to: string): string => JSON.stringify(relativePath(from, to));

/** A Prepared program cannot spread a list whose length only run time knows, so every length has its own call. */
function callSource(callee: string, { parameters }: FunctionKind): string {
  const call = (count: number) => `${callee}(${Array.from({ length: count }, (_, i) => `args[${i}]`).join(", ")})`;
  const shorter = Array.from({ length: parameters }, (_, count) => `args.length === ${count} ? ${call(count)} : `);
  return shorter.join("") + call(parameters);
}
