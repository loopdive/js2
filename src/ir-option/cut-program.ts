// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) A program cut into parts that are compiled apart: each package, and the program's own files between them. The
// parts are stretches of the order in which the files run, so what a part imports of another one has run already, and a
// value taken then is the one an import would read, unless the exporting module changes it later.

import { evaluationOrder } from "../ir/modules/module-evaluation-order.js";
import { type ModuleRequest, moduleGraph, NotLinkable, type ProgramFiles, type ProgramModule } from "./module-graph.js";

/** The global by which the parts of a program hand each other their exports. It is gone before the entry's own code. */
export const PARTS_GLOBAL = "__js2ProgramParts";

const PART_ENTRY = "<program part>.js";
const PARTS_END = "<program parts end>.js";

/** Makes the global. It runs before every part. */
export const PARTS_START = `// @ts-nocheck\nObject.defineProperty(globalThis, "${PARTS_GLOBAL}", { value: {}, configurable: true });\nexport {};\n`;

/** Neighbours that come from packages are one part while they are this small: each part costs a compile of its own. */
const SMALL_PART = 100_000;

interface Stretch {
  /** The directory of the package, or `""` for the program's own files. */
  owner: string;
  modules: ProgramModule[];
}

const packageOf = (file: string): string =>
  file.startsWith("<node-") ? "<node>" : (/^.*\/node_modules\/(?:@[^/]+\/)?[^/]+\//.exec(`/${file}`)?.[0] ?? "");

const textSize = ({ modules }: Stretch): number => modules.reduce((size, { source }) => size + source.text.length, 0);

/** The stretch of `stretches` from the one at `first` to the one at `last`. */
function joinStretches(stretches: Stretch[], first: number, last: number): void {
  const joined = stretches.slice(first, last + 1);
  const isOwn = joined.some(({ owner }) => owner === "");
  stretches.splice(first, joined.length, {
    owner: isOwn ? "" : joined[0]!.owner,
    modules: joined.flatMap(({ modules }) => modules),
  });
}

/** Whether a value that is taken when the importing part starts is the binding's for good. */
const isSettled = ({ module, names }: ModuleRequest): boolean =>
  (names === "all" ? module.exportNames() : names).every((name) => module.binding(name)?.changes === false);

/** Two stretches that cannot be apart, the first pair that is found. */
function inseparable(stretches: readonly Stretch[]): readonly [number, number] | undefined {
  const at = new Map(stretches.flatMap(({ modules }, index) => modules.map((module) => [module, index] as const)));
  for (const [index, { modules }] of stretches.entries())
    for (const request of modules.flatMap(({ requests }) => requests)) {
      const target = at.get(request.module)!;
      if (target > index) return [index, target];
      if (target < index && !isSettled(request)) return [target, index];
    }
  return undefined;
}

function stretchesOf(order: readonly ProgramModule[]): Stretch[] {
  const stretches: Stretch[] = [];
  for (const module of order) {
    const owner = packageOf(module.file);
    const last = stretches.at(-1);
    if (last?.owner === owner) last.modules.push(module);
    else stretches.push({ owner, modules: [module] });
  }
  for (let pair = inseparable(stretches); pair; pair = inseparable(stretches)) joinStretches(stretches, ...pair);
  for (let at = stretches.length - 1; at > 0; at--) {
    const [before, here] = [stretches[at - 1]!, stretches[at]!];
    if (before.owner && here.owner && textSize(before) + textSize(here) <= SMALL_PART)
      joinStretches(stretches, at - 1, at);
  }
  return stretches;
}

/** The modules in the order in which their evaluation begins, so that requesting them in it runs them in their order. */
function visitOrder(entry: ProgramModule): ProgramModule[] {
  const visited = new Set<ProgramModule>();
  const visit = (module: ProgramModule): void => {
    if (visited.has(module)) return;
    visited.add(module);
    for (const request of module.requests) visit(request.module);
  };
  visit(entry);
  return [...visited];
}

const quoted = (text: string): string => JSON.stringify(text);

/** Stands for `module` in a later part, with those of its exports that the part asks for. */
function standIn(module: ProgramModule, names: Iterable<string>): string {
  const sorted = [...names].sort();
  if (sorted.length === 0) return "export {};\n";
  const reads = sorted.map((name, index) => `const x${index} = m[${quoted(name)}];\n`);
  const exports = sorted.map((name, index) => `x${index} as ${/^[\w$]+$/.test(name) ? name : quoted(name)}`);
  return `// @ts-nocheck\nconst m = ${PARTS_GLOBAL}[${quoted(module.file)}];\n${reads.join("")}export { ${exports.join(", ")} };\n`;
}

class PartWriter {
  readonly #partOf: ReadonlyMap<ProgramModule, Stretch>;
  /** What later parts ask of a module, by the asking part. */
  readonly #asked = new Map<Stretch, Map<ProgramModule, Set<string>>>();
  readonly #given = new Set<ProgramModule>();

  constructor(
    readonly program: ProgramFiles,
    stretches: readonly Stretch[],
    readonly visited: readonly ProgramModule[],
  ) {
    this.#partOf = new Map(stretches.flatMap((part) => part.modules.map((module) => [module, part] as const)));
    for (const part of stretches) {
      const asked = new Map<ProgramModule, Set<string>>();
      this.#asked.set(part, asked);
      for (const { module, names } of part.modules.flatMap(({ requests }) => requests)) {
        if (this.#partOf.get(module) === part) continue;
        const all = names === "all" ? module.exportNames() : names;
        if (all.length > 0) this.#given.add(module);
        asked.set(module, new Set([...(asked.get(module) ?? []), ...all]));
      }
    }
  }

  /** The files of `part`, and in place of those it imports from earlier parts their stand-ins. */
  #filesOf(part: Stretch): Record<string, string> {
    const own = part.modules.map(({ file, source }) => [file, source.text] as const);
    const others = Array.from(
      this.#asked.get(part)!,
      ([module, names]) => [module.file, standIn(module, names)] as const,
    );
    return Object.fromEntries([...own, ...others]);
  }

  /** A stand-in imports nothing. */
  #resolutionsOf(part: Stretch): Record<string, Record<string, string>> {
    const all = this.program.resolutions ?? {};
    return Object.fromEntries(part.modules.flatMap(({ file }) => (all[file] ? [[file, all[file]]] : [])));
  }

  /** A part before the last: its entry runs its modules and hands on those that later parts import. */
  early(part: Stretch): ProgramFiles {
    const files = this.#filesOf(part);
    const modules = this.visited.filter((module) => this.#partOf.get(module) === part);
    const lines = modules.map((module, index) =>
      this.#given.has(module) ? `import * as m${index} from "m${index}";` : `import "m${index}";`,
    );
    const gives = modules.flatMap((module, index) =>
      this.#given.has(module) ? [`parts[${quoted(module.file)}] = m${index};`] : [],
    );
    files[PART_ENTRY] = ["// @ts-nocheck", ...lines, `const parts = ${PARTS_GLOBAL};`, ...gives, ""].join("\n");
    const entryImports = Object.fromEntries(modules.map(({ file }, index) => [`m${index}`, file]));
    return { files, entry: PART_ENTRY, resolutions: { ...this.#resolutionsOf(part), [PART_ENTRY]: entryImports } };
  }

  /**
   * The last part, whose entry is the program's: what it exports is the program's. The first of its modules to run
   * requests the end of the global, which first runs all that read it.
   */
  last(part: Stretch): ProgramFiles {
    const files = this.#filesOf(part);
    const first = part.modules[0]!.file;
    const readers = Array.from(this.#asked.get(part)!.keys(), ({ file }, index) => [`m${index}`, file] as const);
    const lines = readers.map(([name]) => `import "${name}";`);
    files[first] += `\nimport ${quoted(PARTS_END)};\n`;
    files[PARTS_END] = ["// @ts-nocheck", ...lines, `delete globalThis.${PARTS_GLOBAL};`, "export {};", ""].join("\n");
    const resolutions = this.#resolutionsOf(part);
    return {
      files,
      entry: this.program.entry,
      resolutions: {
        ...resolutions,
        [first]: { ...resolutions[first], [PARTS_END]: PARTS_END },
        [PARTS_END]: Object.fromEntries(readers),
      },
    };
  }

  /** Whether the modules of `part` run in their order when its entry requests them. */
  keepsOrder(part: Stretch): boolean {
    const own = (module: ProgramModule): boolean => this.#partOf.get(module) === part;
    const requested = (module: ProgramModule) => module.requests.map((request) => request.module).filter(own);
    const order = evaluationOrder(this.visited.filter(own), requested);
    return order.every((module, index) => module === part.modules[index]);
  }
}

/** The parts of `program` in the order they run in. */
export function cutProgram(program: ProgramFiles): readonly ProgramFiles[] {
  const entry = moduleGraph(program);
  const order = evaluationOrder([entry], ({ requests }) => requests.map(({ module }) => module));
  const stretches = stretchesOf(order);
  if (stretches.length === 1) throw new NotLinkable("it has no package that can be compiled apart from its own code");
  const writer = new PartWriter(program, stretches, visitOrder(entry));
  if (!stretches.every((part) => writer.keepsOrder(part)))
    throw new NotLinkable("its modules import each other in a circle");
  return stretches.map((part, index) => (index < stretches.length - 1 ? writer.early(part) : writer.last(part)));
}
