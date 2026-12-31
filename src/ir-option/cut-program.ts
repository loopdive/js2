// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) A program cut into parts that are compiled apart: each package, and the program's own files between them. The
// parts are stretches of the order in which the files run, so what a part imports of another one has run already, and a
// value taken then is the one an import would read, unless the exporting module changes it later. (#10208) A large file is
// several modules for this, its pieces.

import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { evaluationOrder } from "../ir/modules/module-evaluation-order.js";
import { spelledPropertyNames } from "../shared/contracts/regexp-unicode-ranges.js";
import { packageDirectory } from "../shared/package-directory.js";
import { ts } from "../ts-api.js";
import { editText, type TextEdit } from "./edited-text.js";
import { type CutFiles, withFilesCut } from "./large-files.js";
import {
  type ModuleGraph,
  moduleGraph,
  type ModuleRequest,
  NotLinkable,
  type ProgramFiles,
  type ProgramModule,
} from "./module-graph.js";

/** The global by which the parts of a program hand each other their modules. It is gone before the entry's own code. */
export const PARTS_GLOBAL = "__js2ProgramParts";

/** The name under which a stand-in exports the namespace object of its module, which is one object for all parts. */
const NAMESPACE = "__js2Namespace";

const START_ENTRY = "<program start>.js";
const PART_ENTRY = "<program part>.js";
const PARTS_END = "<program parts end>.js";

/** Neighbours that come from packages are one part while they are this small: each part costs a compile of its own. */
const SMALL_PART = 100_000;

/** A part of a program, which is compiled as a program of its own. */
export interface ProgramPart extends ProgramFiles {
  /** The large files that it has a piece of. */
  readonly cutFrom: readonly string[];
}

export interface CutProgram extends Pick<CutFiles, "origins"> {
  /** In the order they run in. */
  readonly parts: readonly ProgramPart[];
}

interface Stretch {
  /** The directory of the package, the first file for a piece of a large one, or `""` for the program's own files. */
  owner: string;
  modules: ProgramModule[];
}

function ownerOf(file: string, origins: CutFiles["origins"]): string {
  const origin = origins.get(normalizeMultiFileName(file));
  if (origin && origin.group !== origin.file) return origin.group;
  return file.startsWith("<node-") ? "<node>" : packageDirectory(file);
}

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

/** Whether each value that is taken when the importing part starts is the export's for good. */
const isSettled = ({ module, names }: ModuleRequest, graph: ModuleGraph): boolean =>
  (names === "all" ? graph.starNames(module) : names).every((name) => graph.isSettled(module, name));

/** Two stretches that cannot be apart, the first pair that is found. */
function inseparable(stretches: readonly Stretch[], graph: ModuleGraph): readonly [number, number] | undefined {
  const at = new Map(stretches.flatMap(({ modules }, index) => modules.map((module) => [module, index] as const)));
  for (const [index, { modules }] of stretches.entries())
    for (const request of modules.flatMap(({ requests }) => requests)) {
      const target = at.get(request.module)!;
      if (target > index) return [index, target];
      if (target < index && !isSettled(request, graph)) return [target, index];
    }
  return undefined;
}

function stretchesOf(order: readonly ProgramModule[], graph: ModuleGraph, origins: CutFiles["origins"]): Stretch[] {
  const stretches: Stretch[] = [];
  for (const module of order) {
    const owner = ownerOf(module.file, origins);
    const last = stretches.at(-1);
    if (last?.owner === owner) last.modules.push(module);
    else stretches.push({ owner, modules: [module] });
  }
  for (let pair = inseparable(stretches, graph); pair; pair = inseparable(stretches, graph))
    joinStretches(stretches, ...pair);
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

const exportName = (name: string): string => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quoted(name));

interface GivenName {
  readonly module: ProgramModule;
  readonly name: string;
}

/**
 * Stands for `module` in a later part, with what the part asks of it. What is `givenBy` the stand-in of another module
 * comes from there: `export *` of both has to find one binding.
 */
function standIn(module: ProgramModule, names: readonly string[], givenBy: (name: string) => GivenName): string {
  if (names.length === 0) return "export {};\n";
  const lines = names.map((name, index) => {
    const given = givenBy(name);
    if (given.module !== module)
      return `export { ${exportName(given.name)} as ${exportName(name)} } from ${quoted(given.module.file)};`;
    const value = name === NAMESPACE ? "m" : `m[${quoted(name)}]`;
    return `const x${index} = ${value};\nexport { x${index} as ${exportName(name)} };`;
  });
  return ["// @ts-nocheck", `const m = ${PARTS_GLOBAL}.get(${quoted(module.file)});`, ...lines, ""].join("\n");
}

/** Requests modules by names that its `resolutions` tell, so that they run in that order. */
function requestsFor(modules: Iterable<ProgramModule>, prefix: string) {
  const names = Array.from(modules, ({ file }, index) => [`${prefix}${index}`, file] as const);
  return { lines: names.map(([name]) => `import "${name}";`), resolutions: Object.fromEntries(names) };
}

const blank = (text: string): string => text.replace(/[^\r\n]/g, " ");

/**
 * The text of a module that takes the namespace object of `requests` from their stand-ins instead of making one. No
 * other code gets another place: the statement leaves a gap, and a new one stands at the end.
 */
function withSharedNamespaces({ source }: ProgramModule, requests: readonly ModuleRequest[]): string {
  const edits: TextEdit[] = [];
  const added: string[] = [];
  for (const { statement, namespace } of requests) {
    if (!namespace) continue;
    const from = statement.moduleSpecifier!.getText();
    const isImport = ts.isImportDeclaration(statement);
    added.push(`\n${isImport ? "import" : "export"} { ${NAMESPACE} as ${namespace.name.getText()} } from ${from};`);
    const other = isImport ? statement.importClause!.name : undefined;
    const start = other?.end ?? statement.getStart();
    const end = other ? namespace.end : statement.moduleSpecifier!.getStart();
    const gap = blank(source.text.slice(start, end));
    edits.push([start, end, other ? gap : `import${gap.slice("import".length)}`]);
  }
  return editText(source.text, [...edits, [source.text.length, source.text.length, added.join("")]]).text;
}

class PartWriter {
  readonly #partOf: ReadonlyMap<ProgramModule, Stretch>;
  /** What a part asks of modules in earlier ones. */
  readonly #asked = new Map<Stretch, Map<ProgramModule, Set<string>>>();
  readonly #given = new Set<ProgramModule>();

  constructor(
    readonly program: ProgramFiles,
    readonly graph: ModuleGraph,
    stretches: readonly Stretch[],
    readonly visited: readonly ProgramModule[],
  ) {
    this.#partOf = new Map(stretches.flatMap((part) => part.modules.map((module) => [module, part] as const)));
    for (const part of stretches) {
      const asked = new Map<ProgramModule, Set<string>>();
      this.#asked.set(part, asked);
      for (const request of part.modules.flatMap((module) => this.#requestsOfOthers(module))) {
        const names = this.#namesOf(request);
        asked.set(request.module, new Set([...(asked.get(request.module) ?? []), ...names]));
        if (names.length > 0) this.#given.add(request.module);
      }
    }
  }

  /** Those of the module's requests that name a module of an earlier part. */
  #requestsOfOthers(module: ProgramModule): readonly ModuleRequest[] {
    return module.requests.filter((request) => this.#partOf.get(request.module) !== this.#partOf.get(module));
  }

  #namesOf({ module, names, namespace }: ModuleRequest): readonly string[] {
    if (names === "all") return this.graph.starNames(module);
    return namespace ? [...names, NAMESPACE] : names;
  }

  /** The files of `part`, and in place of those it imports from earlier parts their stand-ins. */
  #filesOf(part: Stretch): Record<string, string> {
    const own = part.modules.map(
      (module) => [module.file, withSharedNamespaces(module, this.#requestsOfOthers(module))] as const,
    );
    const givers = new Map<unknown, GivenName>();
    const others = Array.from(this.#asked.get(part)!, ([module, names]) => {
      const givenBy = (name: string): GivenName => {
        const binding = name === NAMESPACE ? module : this.graph.bindingOf(module, name);
        if (!givers.has(binding)) givers.set(binding, { module, name });
        return givers.get(binding)!;
      };
      return [module.file, standIn(module, [...names].sort(), givenBy)] as const;
    });
    return Object.fromEntries([...own, ...others]);
  }

  /** The import edges between `files`. Those of an import of types lead nowhere, and stand-ins name files. */
  #resolutionsOf(part: Stretch, files: Readonly<Record<string, string>>): Record<string, Record<string, string>> {
    const own = part.modules.map(({ file }) => {
      const edges = Object.entries(this.program.resolutions?.[file] ?? {});
      return [file, Object.fromEntries(edges.filter(([, target]) => target in files))] as const;
    });
    const standIns = Array.from(this.#asked.get(part)!.keys(), ({ file }) => file);
    const toEach = Object.fromEntries(standIns.map((file) => [file, file]));
    return Object.fromEntries([...own, ...standIns.map((file) => [file, toEach] as const)]);
  }

  /** A part before the last: its entry runs its modules, after all that read the global, and hands on what is asked. */
  early(part: Stretch): ProgramFiles {
    const files = this.#filesOf(part);
    const readers = requestsFor(this.#asked.get(part)!.keys(), "r");
    const modules = this.visited.filter((module) => this.#partOf.get(module) === part);
    const runs = requestsFor(modules, "m");
    const given = modules.flatMap((module, index) => (this.#given.has(module) ? [{ file: module.file, index }] : []));
    files[PART_ENTRY] = [
      "// @ts-nocheck",
      ...readers.lines,
      ...runs.lines,
      ...given.map(({ index }) => `import * as m${index} from "m${index}";`),
      `const parts = ${PARTS_GLOBAL};`,
      ...given.map(({ file, index }) => `parts.set(${quoted(file)}, m${index});`),
      "",
    ].join("\n");
    const resolutions = this.#resolutionsOf(part, files);
    resolutions[PART_ENTRY] = { ...readers.resolutions, ...runs.resolutions };
    return { files, entry: PART_ENTRY, resolutions };
  }

  /**
   * The last part, whose entry is the program's: what it exports is the program's. The first of its modules to run
   * requests the end of the global, which first runs all that read it.
   */
  last(part: Stretch): ProgramFiles {
    const files = this.#filesOf(part);
    const first = part.modules[0]!.file;
    const readers = requestsFor(this.#asked.get(part)!.keys(), "r");
    files[first] += `\nimport ${quoted(PARTS_END)};\n`;
    files[PARTS_END] = [
      "// @ts-nocheck",
      ...readers.lines,
      `try { delete globalThis.${PARTS_GLOBAL}; } catch {}`,
      "export {};",
      "",
    ].join("\n");
    const resolutions = this.#resolutionsOf(part, files);
    resolutions[first] = { ...resolutions[first], [PARTS_END]: PARTS_END };
    resolutions[PARTS_END] = readers.resolutions;
    return { files, entry: this.program.entry, resolutions };
  }

  /** Whether the modules of `part` run in their order when its entry requests them. */
  keepsOrder(part: Stretch): boolean {
    const own = (module: ProgramModule): boolean => this.#partOf.get(module) === part;
    const requested = (module: ProgramModule) => module.requests.map((request) => request.module).filter(own);
    const order = evaluationOrder(this.visited.filter(own), requested);
    return order.every((module, index) => module === part.modules[index]);
  }
}

/** Holds the modules where no code gets at them or changes how they are read, also not one that freezes or patches. */
const PARTS_VALUE = `(() => {
  const modules = { __proto__: null };
  return { __proto__: null, get: (file) => modules[file], set: (file, module) => { modules[file] = module; } };
})()`;

/**
 * The part before all others. It makes the global, and says what the library has to know of the whole program: the
 * properties that a pattern made at run time can name.
 */
function startPart({ files }: ProgramFiles): ProgramFiles {
  const patterns = [...spelledPropertyNames(Object.values(files))].sort().map((name) => quoted(`\\p{${name}}`));
  const text = [
    "// @ts-nocheck",
    `Object.defineProperty(globalThis, "${PARTS_GLOBAL}", { value: ${PARTS_VALUE}, configurable: true });`,
    ...(patterns.length > 0 ? [`new RegExp([${patterns.join(", ")}].join(""), "u");`] : []),
    "export {};",
    "",
  ].join("\n");
  return { files: { [START_ENTRY]: text }, entry: START_ENTRY };
}

/** The parts of `program`. A large file is cut into pieces of about `pieceSize`. */
export function cutProgram(uncut: ProgramFiles, pieceSize?: number): CutProgram {
  const modulesOf = ({ entry }: ModuleGraph) =>
    evaluationOrder([entry], ({ requests }) => requests.map(({ module }) => module));
  const whole = moduleGraph(uncut);
  const { program, origins } = withFilesCut(uncut, modulesOf(whole), pieceSize);
  const graph = program === uncut ? whole : moduleGraph(program);
  const stretches = stretchesOf(modulesOf(graph), graph, origins);
  if (stretches.length === 1)
    throw new NotLinkable("it has no package or large file that can be compiled apart from its other code");
  const writer = new PartWriter(program, graph, stretches, visitOrder(graph.entry));
  if (!stretches.every((part) => writer.keepsOrder(part)))
    throw new NotLinkable("its modules import each other in a circle");
  const last = stretches.pop()!;
  const parts = [startPart(program), ...stretches.map((part) => writer.early(part)), writer.last(last)];
  const cutFrom = ({ files }: ProgramFiles): string[] => [
    ...new Set(Object.keys(files).flatMap((file) => origins.get(normalizeMultiFileName(file))?.file ?? [])),
  ];
  return { parts: parts.map((part) => ({ ...part, cutFrom: cutFrom(part) })), origins };
}
