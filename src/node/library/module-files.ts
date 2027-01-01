// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Joins Node's modules to a program that imports them: one file with Node's library for all of them, so that they share
 * what they load, and a file for each module that exports its members.
 */
import type { CompiledLibrary } from "../../compiler/program-library.js";
import { LOADER_EXPORT } from "../contracts/cjs-loader-abi.js";
import {
  normalizeMultiFileName,
  type ProjectModuleResolutions,
  stripMultiFileExtension,
} from "../../checker/multi-file-paths.js";
import { applyEdits, type TextEdit } from "../../shared/written-over-source.js";
import { visitImportCalls } from "../../shared/import-calls.js";
import { ts } from "../../ts-api.js";
import { commandProcess, usesProcess } from "./command-process.js";
import { readsOfGlobalObject } from "./global-object.js";
import { readsGlobal } from "./global-reads.js";
import { MEMBERS } from "./generated/node-files.js";
import { BUFFER, isLeanBufferEnough, leanBufferModule } from "./lean-buffer.js";
import { HTTP, isLeanEnough, leanHttpFiles, leanHttpModule } from "./lean-http.js";
import { libraryText } from "./library-text.js";
import {
  elementMember,
  isModuleStatement,
  type ModuleStatement,
  namedElements,
  takesNamespace,
} from "./module-statements.js";
import { WORKER_THREADS_GLOBAL } from "../../wasi/contracts/thread-host.js";
import { CONSOLE, GET_BUILTIN, isNamedBuiltin, PROCESS } from "./module-names.js";
import { withConsoleAsNeeded } from "./node-console.js";
import { withPerformanceAsNeeded } from "./node-performance.js";
import { withStreamsAsNeeded } from "./node-web-streams.js";
import { addUse, type ModuleUses, moduleUsesOf } from "./outline.js";
import { privateFileSetup } from "./private-files.js";
import { MODULE_TYPES } from "./module-types.js";
import { suffices } from "./provided-modules.js";
import { SHIPPED_LIBRARY, WASI_LIBRARY } from "./shipped-library.js";
import { withScriptsVm } from "./vm-module.js";
import { PERF_HOOKS, PERFORMANCE_CLASSES } from "../../shared/contracts/performance-names.js";
import { WEB_STREAM_CLASSES, WEB_STREAMS } from "../../shared/contracts/web-stream-names.js";
import { LIBRARY_FILE, moduleFile, OBJECT_URL_FILE, SCRIPTS_VM } from "../contracts/node-library-files.js";
import { hasNodeGlobals, type NodeImportOptions, shippedModule } from "./shipped-modules.js";

/** What a file takes of a module. */
interface Taking {
  /** What the file takes of the module, by all its imports of that name. */
  readonly members: ReadonlySet<string> | "all";
  /** The members it exports to the file by name. */
  readonly names: readonly string[];
  /** Whether it takes a namespace and uses it as a value. */
  readonly whole: boolean;
  /** (#9899) The global of Node that it reads as a property of the global object. */
  readonly ofGlobalObject?: string;
  /** Whether it is erased, as `import type` is, so that nothing of the module runs for it. */
  readonly typeOnly: boolean;
}

export interface NodeImport extends Taking {
  readonly source: ts.SourceFile;
  /** The name in the import; for a file that reads the module, or a member of it, as a global the import to add. */
  readonly place: ts.StringLiteral | string;
  readonly id: string;
}

/** The globals of Node that its modules are, or have as a `member`, each with the import that says the same. */
const GLOBALS: readonly { name: string; id: string; member?: string; statement: string }[] = [
  ...[PROCESS, CONSOLE].map((name) => ({ name, id: name, statement: `import ${name} from` })),
  ...[
    ["Buffer", BUFFER],
    ["URLPattern", "url"],
    ...[...WEB_STREAM_CLASSES.own, ...WEB_STREAM_CLASSES.lacking].map((name) => [name, WEB_STREAMS]),
    ...["performance", ...PERFORMANCE_CLASSES].map((name) => [name, PERF_HOOKS]),
  ].map(([name, id]) => ({ name: name!, id: id!, member: name, statement: `import { ${name} } from` })),
];

const TIMERS = ["setImmediate", "setInterval", "setTimeout"] as const;

/** Whether the file `name` can wait. One that only names a member so, or has the word in a text, cannot. */
function readsTimers(name: string, text: string): boolean {
  if (!TIMERS.some((timer) => text.includes(timer))) return false;
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  return TIMERS.some((timer) => readsGlobal(source, timer)) || readsOfGlobalObject(source, TIMERS).size > 0;
}

/** What a program takes of one module. */
interface TakenModule {
  readonly names: ReadonlySet<string>;
  /** Whether a namespace of it is used as a value. */
  readonly whole: boolean;
  readonly typeOnly: boolean;
  /** The globals that the program reads as properties of the global object. */
  readonly ofGlobalObject: ReadonlySet<string>;
}

/** The files of a program and which of them each import with a specifier of its own means. */
export interface ProgramFiles {
  readonly files: Readonly<Record<string, string>>;
  /** Of a program whose imports were resolved on disk. In any other, a file `path.ts` answers `import "path"`. */
  readonly resolutions?: ProjectModuleResolutions;
  /** (#9899) The globals of Node that the program finds on the global object. */
  readonly onGlobalObject?: readonly string[];
  /** (#10012) Of a command that takes all its modules of Node from a compiled library, which it still has to fit on. */
  readonly onCompiledLibrary?: { readonly library: CompiledLibrary; readonly setsUpProcess: boolean };
}

/** The members that `statement` takes by name; a namespace takes those that are read of it. */
function takenNames(statement: ModuleStatement, members: NodeImport["members"]): readonly string[] {
  if (takesNamespace(statement)) return members === "all" ? [] : [...members];
  return namedElements(statement)
    .map(elementMember)
    .filter((name) => name !== "default");
}

function isTypeOnly(statement: ModuleStatement): boolean {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
  if (clause?.isTypeOnly) return true;
  if (clause && ts.isImportClause(clause) && clause.name) return false;
  const elements = namedElements(statement);
  return elements.length > 0 && elements.every((element) => element.isTypeOnly);
}

/** `cjs-created-require.ts` has answered the calls of `createRequire` that it can, and the others end the program by name. */
const onlyCreatesRequire = (members: NodeImport["members"], names: NodeImport["names"]): boolean =>
  members !== "all" && !names.includes(LOADER_EXPORT) && [...members].every((name) => name === "createRequire");

/** The imports of Node's modules in the file `name` that nothing else in the program answers, the global `process` as one. */
function nodeImports(
  source: ts.SourceFile,
  name: string,
  { files, resolutions }: ProgramFiles,
  options: NodeImportOptions,
  mayUseAlias: boolean,
): NodeImport[] {
  const answered = (specifier: string): boolean =>
    resolutions
      ? specifier in (resolutions[name] ?? {})
      : Object.keys(files).some((file) => stripMultiFileExtension(normalizeMultiFileName(file)) === specifier);
  const builtin = (specifier: string) =>
    answered(specifier)
      ? undefined
      : shippedModule(specifier, options.provided !== undefined, options.privateFs, options.isForNode);
  let uses: ModuleUses | undefined;
  const imports = source.statements.flatMap((statement): NodeImport[] => {
    if (!isModuleStatement(statement)) return [];
    const { moduleSpecifier: specifier } = statement;
    if (!specifier || !ts.isStringLiteral(specifier)) return [];
    const id = builtin(specifier.text);
    if (id === undefined) return [];
    uses ??= moduleUsesOf(name, files[name]!);
    const members = uses.get(specifier.text)!;
    const names = takenNames(statement, members);
    if (id === "module" && onlyCreatesRequire(members, names)) return [];
    return [
      {
        source,
        place: specifier,
        id,
        members,
        names,
        whole: members === "all" && takesNamespace(statement),
        typeOnly: isTypeOnly(statement),
      },
    ];
  });
  // A dynamic request takes the complete namespace. Keep the edge lazy
  // and give it the very same resolution as a static namespace import.
  if (options.isForNode && options.provided)
    visitImportCalls(source, ({ arguments: [place] }) => {
      if (!place || !ts.isStringLiteral(place)) return;
      const id = builtin(place.text);
      if (id) imports.push({ source, place, id, members: "all", names: [], whole: true, typeOnly: false });
    });
  if (!hasNodeGlobals(options)) return imports;
  const ofGlobalObject = readsOfGlobalObject(
    source,
    GLOBALS.map((global) => global.name),
  );
  const globals = GLOBALS.flatMap(({ id, name: global, member, statement }): NodeImport[] => {
    const isRead = files[name]!.includes(global) && readsGlobal(source, global);
    if (!isRead && !ofGlobalObject.has(global)) return [];
    // `console` is one object, of which nothing can be left out.
    const members =
      id === CONSOLE ? "all" : member ? new Set([member]) : (uses ?? moduleUsesOf(name, files[name]!)).get(id);
    if (members === undefined) return [];
    const taking = { source, id, members, whole: false, typeOnly: false };
    return [
      ...(isRead ? [{ ...taking, place: statement, names: member ? [member] : [] }] : []),
      ...(ofGlobalObject.has(global) ? [{ ...taking, place: "import", names: [], ofGlobalObject: global }] : []),
    ];
  });
  // An earlier dependency can inspect or replace the alias via globalThis before any module reads bare global.
  if (
    mayUseAlias &&
    source.text.includes("global") &&
    (readsGlobal(source, "global") || readsGlobal(source, "globalThis"))
  ) {
    globals.push({
      source,
      id: "global",
      place: "import",
      members: new Set(),
      names: [],
      whole: false,
      typeOnly: false,
    });
  }
  return [...imports, ...globals];
}

/** `imports` without those of a module that the environment has with all that they take of it. */
function notProvided<Import extends NodeImport>(
  imports: readonly Import[],
  provided: NodeImportOptions["provided"],
): readonly Import[] {
  if (provided === undefined) return imports;
  const beyond = imports.filter(({ id, members, source, ofGlobalObject }) => {
    const own = provided(id);
    return own === undefined || ofGlobalObject || !suffices(own, members, source);
  });
  const ids = new Set(beyond.map(({ id }) => id));
  if (usesProcess(ids)) ids.add(PROCESS);
  return imports.filter(({ id }) => ids.has(id));
}

/** What the files take of the modules that they get by a name from `process.getBuiltinModule`, which needs no import. */
function addNamedBuiltins(all: ModuleUses, source: ts.SourceFile, options: NodeImportOptions): void {
  if (!source.text.includes(GET_BUILTIN)) return;
  const uses = moduleUsesOf(source.fileName, source.text);
  const visit = (node: ts.Node): void => {
    if (isNamedBuiltin(node)) {
      const [{ text: name }] = node.arguments;
      const id = shippedModule(name, options.provided !== undefined, options.privateFs, options.isForNode);
      if (id) addUse(all, id, uses.get(name) ?? "all");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Makes the global `name`, which its module has, a property of the global object, as in Node, where no loop over it finds it. */
function definedGlobal(name: string): string {
  const { member } = GLOBALS.find((global) => global.name === name)!;
  const value = member ? `nodeModule.${member}` : "nodeModule";
  return `Object.defineProperty(globalThis, ${JSON.stringify(name)}, { value: ${value}, writable: true, configurable: true });`;
}

function moduleText(id: string, { names, whole, typeOnly, ofGlobalObject }: TakenModule): string {
  const members = MEMBERS[id]!.flatMap((name): [string, string][] => {
    if (names.has(name)) return [[name, `nodeModule.${name}`]];
    return whole ? [[name, `memberOf("${name}")`]] : [];
  });
  return [
    "// @ts-nocheck",
    ...(typeOnly ? [] : [`import { load } from ${JSON.stringify(LIBRARY_FILE)};`]),
    MODULE_TYPES[id] ?? "/** @typedef {any} Module */",
    `const nodeModule = /** @type {Module} */ (${typeOnly ? "{}" : `load(${JSON.stringify(id)})`});`,
    "export default nodeModule;",
    ...[...ofGlobalObject].map(definedGlobal),
    ...(!whole && names.has(LOADER_EXPORT) ? [`export const ${LOADER_EXPORT} = () => nodeModule;`] : []),
    // A namespace reads every member, also one that the program names nowhere and whose module it therefore lacks.
    ...(whole ? ["const memberOf = (name) => { try { return nodeModule[name]; } catch { return undefined; } };"] : []),
    ...members.flatMap(([name, value], index) => [
      `const member${index} = ${value};`,
      `export { member${index} as ${name} };`,
    ]),
    "",
  ].join("\n");
}

/** `.on`, `.emit`: the methods of an emitter that the program reads, of whatever object. */
const EMITTER_METHOD =
  /(?<=\.\s*)(?:addListener|emit|eventNames|getMaxListeners|listenerCount|listeners|off|on|once|prependListener|prependOnceListener|rawListeners|removeAllListeners|removeListener|setMaxListeners)\b/g;

/** The methods that the outputs of `process` may be asked for (`scripts/node/lib/runtime/process.js`). */
const readEmitterMethods = (files: ProgramFiles["files"]): ReadonlySet<string> =>
  new Set(Object.values(files).flatMap((text) => text.match(EMITTER_METHOD) ?? []));

/**
 * The checker takes `node:` in a text for a program that runs in Node, so that an import says `node|path`: a name of the
 * same length, which keeps the places of errors.
 */
const withoutScheme = (specifier: string): string => specifier.replace(/^node:/, "node|");

/** `program`, whose imports of Node's modules now mean the files that stand for them, with those files. */
export function joinNodeModules(program: ProgramFiles, options: NodeImportOptions = {}): ProgramFiles {
  const taken = new Map<string, TakenModule>();
  const uses: ModuleUses = new Map();
  const files = { ...program.files };
  const resolutions = { ...program.resolutions };
  /** Imports `target` at the end of `file`, which keeps the places of errors. */
  const append = (file: string, statement: string, target: string): void => {
    files[file] += `\n${statement} ${JSON.stringify(target)};\n`;
    resolutions[file] = { ...resolutions[file], [target]: target };
  };
  const isCommand = options.provided !== undefined;
  const texts = Object.values(program.files);
  const words = new Set(texts.flatMap((text) => text.match(/[\w$]+/g) ?? []));
  const mayUseAlias = options.isForNode === true && words.has("global");
  const sources = Object.entries(program.files).flatMap(([file, text]) =>
    file.endsWith(".json") ? [] : [{ file, source: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) }],
  );
  const all = sources.flatMap(({ file, source }) =>
    nodeImports(source, file, program, options, mayUseAlias).map((taking) => ({ file, ...taking })),
  );
  const asNeeded = [withConsoleAsNeeded, withPerformanceAsNeeded, withStreamsAsNeeded] as const;
  const vm = withScriptsVm(asNeeded.reduce<typeof all>((rest, choose) => [...choose(rest, texts)], all));
  if ("what" in vm) {
    if (!options.unsupported) throw new Error(vm.what);
    options.unsupported(vm.what, vm.at);
    return program;
  }
  const { imports } = vm;
  const take = (id: string, { members, names, whole, typeOnly, ofGlobalObject }: Taking): void => {
    if (!typeOnly) addUse(uses, id, members);
    const known = taken.get(id);
    taken.set(id, {
      names: new Set([...(known?.names ?? []), ...names]),
      whole: whole || known?.whole === true,
      typeOnly: typeOnly && known?.typeOnly !== false,
      ofGlobalObject: new Set([...(known?.ofGlobalObject ?? []), ...(ofGlobalObject ? [ofGlobalObject] : [])]),
    });
  };
  // A Worker needs the same mutable process as the application, including changes before construction.
  const exposed = options.forWorkerFiles
    ? imports.map((item) => (item.id === PROCESS && !item.typeOnly ? { ...item, ofGlobalObject: PROCESS } : item))
    : imports;
  const beyond = notProvided(exposed, options.provided);
  // `mock.timers` of `node:test` puts a clock in place of `Date`, and on a compiled library that global stays the realm's.
  const mayReplaceDate = imports.some(({ id }) => id === "test") && words.has("mock") && words.has("timers");
  const reads = (name: string) =>
    sources.some(
      ({ source }) =>
        source.text.includes(name) && (readsGlobal(source, name) || readsOfGlobalObject(source, [name]).has(name)),
    );
  const objectURLs =
    hasNodeGlobals(options) &&
    (words.has("createObjectURL") || words.has("revokeObjectURL")) &&
    (reads("URL") || reads("fetch") || reads("Blob") || reads("File"));
  // A local HTTP client and its server must use the same TCP registry in the command.
  const fetchHttp =
    isCommand && beyond.some(({ id, typeOnly }) => !typeOnly && (id === HTTP || id === "net")) && reads("fetch");
  // A script of `vm` has a realm of its own, and a compiled library's cannot be made twice.
  const fitsLibrary = !objectURLs && !fetchHttp && !mayReplaceDate && vm.text === undefined;
  const compiled = fitsLibrary && beyond.some(({ typeOnly }) => !typeOnly) ? options.compiledLibrary?.() : undefined;
  const selected = compiled ? exposed : beyond;
  for (const taking of selected) take(taking.id, taking);
  // A require binding is private. When the namespace escapes, keep its
  // loader in a separate module that returns the same default object.
  const edits = new Map<string, TextEdit[]>();
  for (const { file, place, id, names } of selected) {
    const target = moduleFile(id);
    if (typeof place === "string") {
      append(file, place, target);
      continue;
    }
    const separate = names.includes(LOADER_EXPORT) && taken.get(id)!.whole;
    const key = separate ? moduleFile("require/" + id) : withoutScheme(place.text);
    if (separate) {
      files[key] = `import value from ${JSON.stringify(target)};\nexport const ${LOADER_EXPORT} = () => value;\n`;
      resolutions[key] = { [target]: target };
    }
    if (key !== place.text) {
      const changes = edits.get(file) ?? [];
      changes.push({ pos: place.getStart() + 1, end: place.end - 1, text: key });
      edits.set(file, changes);
    }
    resolutions[file] = { ...resolutions[file], [key]: separate ? key : target };
  }
  for (const [file, changes] of edits) files[file] = applyEdits(files[file]!, changes);
  if (objectURLs) {
    // Both URL constructors and fetch must see the same Blob handles.
    const members = new Set(["Blob", "File", "resolveObjectURL"]);
    for (const member of members) words.add(member);
    addUse(uses, "buffer", members);
    addUse(uses, "url", new Set(["URL", "URLSearchParams"]));
    addUse(uses, "internal/blob", new Set(["kHandle"]));
    files[OBJECT_URL_FILE] = "";
    append(OBJECT_URL_FILE, "import", LIBRARY_FILE);
    for (const { file, source } of sources)
      if (/\b(URL|Blob|File|fetch|Request|Response|FormData)\b/.test(source.text))
        append(file, "import", OBJECT_URL_FILE);
  }
  if (taken.size === 0 && !objectURLs) return program;
  if (uses.has(PROCESS)) for (const { source } of sources) addNamedBuiltins(uses, source, options);
  const library = isCommand ? WASI_LIBRARY : SHIPPED_LIBRARY;
  // A self-contained module supplies its own exports and needs no Node loader.
  const standalone = (id: string, text: string) => {
    files[moduleFile(id)] = text;
    uses.delete(id);
    taken.delete(id);
  };
  // One side effect per realm, not a local const. A write through one spelling must be seen through the other.
  const alias = taken.has("global");
  if (alias) standalone("global", "globalThis.global = globalThis; export {};");
  if (fetchHttp) addUse(uses, HTTP, new Set(["request"]));
  // The lean server waits for connections through the system.
  const http = isCommand && !compiled ? uses.get(HTTP) : undefined;
  const parsed = http ? sources.map(({ source }) => source) : [];
  if (http && isLeanEnough(http, uses.keys(), parsed)) {
    const hasNodesBuffer = taken.get(BUFFER)?.ofGlobalObject.has("Buffer") || !isLeanBufferEnough(uses, parsed);
    if (hasNodesBuffer)
      take(BUFFER, { members: new Set(["Buffer"]), names: ["Buffer"], whole: false, typeOnly: false });
    else if (taken.has(BUFFER)) standalone(BUFFER, leanBufferModule(taken.get(BUFFER)!.names));
    Object.assign(files, leanHttpFiles(library, hasNodesBuffer));
    standalone(HTTP, leanHttpModule([...http, ...taken.get(HTTP)!.names]));
  }
  if (vm.text !== undefined) standalone(SCRIPTS_VM, vm.text);
  for (const [id, module] of taken) files[moduleFile(id)] = moduleText(id, module);
  let onCompiledLibrary: ProgramFiles["onCompiledLibrary"];
  if (uses.size > 0) {
    const ofProcess = uses.get(PROCESS);
    if (ofProcess !== undefined && ofProcess !== "all" && (ofProcess.has("stdout") || ofProcess.has("stderr")))
      addUse(uses, PROCESS, readEmitterMethods(program.files));
    const ownProcess = isCommand ? commandProcess(uses) : undefined;
    const taking = new Map(uses);
    for (const [id, members] of ownProcess?.modules ?? []) addUse(taking, id, members);
    const text = libraryText(library, taking, (name) => words.has(name), ownProcess?.parts);
    // Each of these calls Node's timers, also in a file that runs before the first import of a module of Node.
    if (ownProcess)
      for (const file of Object.keys(program.files))
        if (readsTimers(file, program.files[file]!)) append(file, "import", LIBRARY_FILE);
    let setUp = ownProcess?.setUp(library, "load") ?? privateFileSetup(options.privateFs);
    // Node's beforeExit must also wait for referenced Worker ports. Hand over just the two handle operations.
    if (ownProcess && words.has(WORKER_THREADS_GLOBAL))
      setUp += `const {setHandleActive, complete} = load.library.internalBinding("timers");
Object.defineProperty(globalThis.${WORKER_THREADS_GLOBAL}, "__js2wasm_handles", {value: {setHandleActive, complete}});
`;
    if (compiled) onCompiledLibrary = { library: compiled, setsUpProcess: setUp !== "" };
    files[LIBRARY_FILE] = `// @ts-nocheck\nconst load = (${text})([], "/");\n${setUp}export { load };\n`;
  }
  const onGlobalObject = GLOBALS.map(({ name }) => name).filter((name) =>
    [...taken.values()].some(({ ofGlobalObject }) => ofGlobalObject.has(name)),
  );
  if (alias) onGlobalObject.push("global");
  return { files, resolutions, onGlobalObject, onCompiledLibrary };
}
