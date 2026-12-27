// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) A program cut into parts that are compiled apart: each package, and the program's own files between them. The
// parts are stretches of the order in which the files run, so what a part imports of another one has run already, and a
// value taken then is the one an import would read, unless the exporting module changes it later.

import { evaluationOrder } from "../ir/modules/module-evaluation-order.js";
import { spelledPropertyNames } from "../shared/contracts/regexp-unicode-ranges.js";
import { ts } from "../ts-api.js";
import { editText, type TextEdit } from "./edited-text.js";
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

function stretchesOf(order: readonly ProgramModule[], graph: ModuleGraph): Stretch[] {
  const stretches: Stretch[] = [];
  for (const module of order) {
    const owner = packageOf(module.file);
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

/** Stands for `module` in a later part, with what the part asks of it. */
function standIn(module: ProgramModule, names: Iterable<string>): string {
  const sorted = [...names].sort();
  if (sorted.length === 0) return "export {};\n";
  const reads = sorted.map((name, index) => {
    const value = name === NAMESPACE ? "m" : `m[${quoted(name)}]`;
    return `const x${index} = ${value};\n`;
  });
  const exports = sorted.map((name, index) => `x${index} as ${/^[A-Za-z_$][\w$]*$/.test(name) ? name : quoted(name)}`);
  return `// @ts-nocheck\nconst m = ${PARTS_GLOBAL}.get(${quoted(module.file)});\n${reads.join("")}export { ${exports.join(", ")} };\n`;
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
      this.#given.has(module) ? [`parts.set(${quoted(module.file)}, m${index});`] : [],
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
    files[PARTS_END] = [
      "// @ts-nocheck",
      ...lines,
      `Reflect.deleteProperty(globalThis, "${PARTS_GLOBAL}");`,
      "export {};",
      "",
    ].join("\n");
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

/**
 * The part before all others. It makes the global, a Map so that freezing all that is global leaves it usable, and says
 * what the library has to know of the whole program: the properties that a pattern made at run time can name.
 */
function startPart({ files }: ProgramFiles): ProgramFiles {
  const patterns = [...spelledPropertyNames(Object.values(files))].sort().map((name) => quoted(`\\p{${name}}`));
  const text = [
    "// @ts-nocheck",
    `Object.defineProperty(globalThis, "${PARTS_GLOBAL}", { value: new Map(), configurable: true });`,
    ...(patterns.length > 0 ? [`new RegExp([${patterns.join(", ")}].join(""), "u");`] : []),
    "export {};",
    "",
  ].join("\n");
  return { files: { [START_ENTRY]: text }, entry: START_ENTRY };
}

/** The parts of `program` in the order they run in. */
export function cutProgram(program: ProgramFiles): readonly ProgramFiles[] {
  const graph = moduleGraph(program);
  const order = evaluationOrder([graph.entry], ({ requests }) => requests.map(({ module }) => module));
  const stretches = stretchesOf(order, graph);
  if (stretches.length === 1) throw new NotLinkable("it has no package that can be compiled apart from its own code");
  const writer = new PartWriter(program, graph, stretches, visitOrder(graph.entry));
  if (!stretches.every((part) => writer.keepsOrder(part)))
    throw new NotLinkable("its modules import each other in a circle");
  const last = stretches.pop()!;
  return [startPart(program), ...stretches.map((part) => writer.early(part)), writer.last(last)];
}
