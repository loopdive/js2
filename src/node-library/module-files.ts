// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Joins Node's modules to a program that imports them: one file with Node's library for all of them, so that they share
 * what they load, and a file for each module that exports its members.
 */
import type { CompiledLibrary } from "../compiler/program-library.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import {
  normalizeMultiFileName,
  type ProjectModuleResolutions,
  stripMultiFileExtension,
} from "../checker/multi-file-paths.js";
import { typeFiles } from "../checker/type-files.js";
import { importExpressions, literalSpecifier } from "../shared/import-calls.js";
import { moduleRequestsBySyntax } from "../shared/module-requests.js";
import { ts } from "../ts-api.js";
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
import { CONSOLE, GET_BUILTIN, isNamedBuiltin, NAVIGATOR, PROCESS } from "./module-names.js";
import { withConsoleAsNeeded } from "./node-console.js";
import { withNavigatorAsNeeded } from "./node-navigator.js";
import { withPerformanceAsNeeded } from "./node-performance.js";
import { withStreamsAsNeeded } from "./node-web-streams.js";
import { URL_CLASSES, URL_MODULE, withUrlsAsNeeded } from "./node-url.js";
import { addUse, type ModuleUses, moduleUsesOf } from "./outline.js";
import { privateFileSetup } from "./private-files.js";
import { MODULE_TYPES } from "./module-types.js";
import { suffices } from "./provided-modules.js";
import { SHIPPED_LIBRARY, WASI_LIBRARY } from "./shipped-library.js";
import { USED_BESIDE } from "./vm-context.js";
import { withScriptsVm } from "./vm-module.js";
import { PERF_HOOKS, PERFORMANCE_CLASSES } from "../shared/contracts/performance-names.js";
import { WEB_STREAM_CLASSES, WEB_STREAMS } from "../shared/contracts/web-stream-names.js";
import { LIBRARY_FILE, moduleFile, SCRIPTS_VM } from "../shared/contracts/node-library-files.js";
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
  readonly place: ts.StringLiteralLike | string;
  readonly id: string;
}

/** The globals of Node that its modules are, or have as a `member`, each with the import that says the same. */
const GLOBALS: readonly { name: string; id: string; member?: string; statement: string }[] = [
  ...[PROCESS, CONSOLE].map((name) => ({ name, id: name, statement: `import ${name} from` })),
  ...[
    ["Buffer", BUFFER],
    ...["URLPattern", ...URL_CLASSES].map((name) => [name, URL_MODULE]),
    ...["navigator", "Navigator"].map((name) => [name, NAVIGATOR]),
    ...[...WEB_STREAM_CLASSES.own, ...WEB_STREAM_CLASSES.lacking].map((name) => [name, WEB_STREAMS]),
    ...["performance", ...PERFORMANCE_CLASSES].map((name) => [name, PERF_HOOKS]),
  ].map(([name, id]) => ({ name: name!, id: id!, member: name, statement: `import { ${name} } from` })),
];

/** Stands for the alias of the global object among the modules. It is a line of its own and takes nothing of the library. */
const ALIAS = "global";

const TIMERS = ["setImmediate", "setInterval", "setTimeout"] as const;

/** Whether the file `name` can wait. One that only names a member so, or has the word in a text, cannot. */
function readsTimers(name: string, text: string): boolean {
  if (!TIMERS.some((timer) => text.includes(timer))) return false;
  const source = parsed(name, text);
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
  readonly entry?: string;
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

/** `cjs-created-require.ts` has answered every use of `createRequire`. */
const onlyCreatesRequire = (members: NodeImport["members"], names: NodeImport["names"]): boolean =>
  members !== "all" && !names.includes(LOADER_EXPORT) && [...members].every((name) => name === "createRequire");

const shippedId = (specifier: string, { provided, privateFs, isForNode }: NodeImportOptions): string | undefined =>
  shippedModule(specifier, provided !== undefined, privateFs, isForNode);

/** The imports of Node's modules in the file `name` that nothing else in the program answers, the global `process` as one. */
function nodeImports(
  name: string,
  { files, resolutions }: ProgramFiles,
  options: NodeImportOptions,
  mayUseAlias: boolean,
): NodeImport[] {
  if (name.endsWith(".json")) return [];
  const answered = (specifier: string): boolean =>
    resolutions
      ? specifier in (resolutions[name] ?? {})
      : Object.keys(files).some((file) => stripMultiFileExtension(normalizeMultiFileName(file)) === specifier);
  const moduleOf = (specifier: string) => (answered(specifier) ? undefined : shippedId(specifier, options));
  const source = parsed(name, files[name]!);
  let uses: ModuleUses | undefined;
  const imports = source.statements.flatMap((statement): NodeImport[] => {
    if (!isModuleStatement(statement)) return [];
    const { moduleSpecifier: specifier } = statement;
    if (!specifier || !ts.isStringLiteral(specifier)) return [];
    const id = moduleOf(specifier.text);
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
  // (#11121) An `import()` answers the namespace, whose uses nobody follows.
  for (const call of importExpressions(source)) {
    const place = literalSpecifier(call);
    const id = place && moduleOf(place.text);
    if (id) imports.push({ source, place, id, members: "all", names: [], whole: true, typeOnly: false });
  }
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
      id: ALIAS,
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
function namedBuiltins(files: ProgramFiles["files"], options: NodeImportOptions): ModuleUses {
  const all: ModuleUses = new Map();
  const naming = Object.fromEntries(Object.entries(files).filter(([, text]) => text.includes(GET_BUILTIN)));
  for (const source of sourcesOf(naming)) {
    const uses = moduleUsesOf(source.fileName, source.text);
    const visit = (node: ts.Node): void => {
      if (isNamedBuiltin(node)) {
        const [{ text: name }] = node.arguments;
        const id = shippedId(name, options);
        if (id) addUse(all, id, uses.get(name) ?? "all");
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return all;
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
    ...(names.has(LOADER_EXPORT) ? [`export const ${LOADER_EXPORT} = () => nodeModule;`] : []),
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

/** The methods that the outputs of `process` may be asked for (`scripts/node-lib/runtime/process.js`). */
const readEmitterMethods = (files: ProgramFiles["files"]): ReadonlySet<string> =>
  new Set(Object.values(files).flatMap((text) => text.match(EMITTER_METHOD) ?? []));

/**
 * The checker takes `node:` in a text for a program that runs in Node, so that an import says `node|path`: a name of the
 * same length, which keeps the places of errors.
 */
const withoutScheme = (specifier: string): string => specifier.replace(/^node:/, "node|");

const parsed = (name: string, text: string): ts.SourceFile =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

/** The files with code. Data names no module, and the parser takes the loader of a `.json` file for broken JSON. */
const sourcesOf = (files: ProgramFiles["files"]): readonly ts.SourceFile[] =>
  Object.entries(files)
    .filter(([name]) => !name.endsWith(".json"))
    .map(([name, text]) => parsed(name, text));

/** (#11108) The files without those of which nothing but types is used. What these take of Node's modules is not, either. */
function loadedFiles({ files, entry, resolutions }: ProgramFiles): ProgramFiles["files"] {
  const mayImportTypes = Object.entries(files).some(
    ([name, text]) => /\.[mc]?tsx?$/.test(name) && text.includes("import"),
  );
  if (!entry || !mayImportTypes) return files;
  const sourceFiles = sourcesOf(files);
  const requests = moduleRequestsBySyntax();
  const mayNameAny = (source: ts.SourceFile): boolean =>
    importExpressions(source).some((call) => !literalSpecifier(call));
  const computedModules = (source: ts.SourceFile) => (mayNameAny(source) ? sourceFiles : []);
  const found = typeFiles({ sourceFiles, requests, computedModules }, { files, entry, resolutions });
  return Object.fromEntries(Object.entries(files).filter(([name]) => !found.has(normalizeMultiFileName(name))));
}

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
  const loaded = loadedFiles(program);
  const texts = Object.values(loaded);
  const words = new Set(texts.flatMap((text) => text.match(/[\w$]+/g) ?? []));
  const mayUseAlias = hasNodeGlobals(options) && Object.values(program.files).some((text) => /\bglobal\b/.test(text));
  // The type analysis still reads a file that is not loaded, so its imports and globals keep their types.
  const all = Object.keys(program.files).flatMap((file) =>
    nodeImports(file, program, options, mayUseAlias).map((taking) => ({
      file,
      ...taking,
      typeOnly: taking.typeOnly || !(file in loaded),
    })),
  );
  const asNeeded = [
    withConsoleAsNeeded,
    withNavigatorAsNeeded,
    withPerformanceAsNeeded,
    withStreamsAsNeeded,
    withUrlsAsNeeded,
  ] as const;
  const vm = withScriptsVm(asNeeded.reduce<typeof all>((rest, choose) => [...choose(rest, texts)], all));
  for (const { what, at } of vm.lacks) {
    if (!options.unsupported) throw new Error(what);
    options.unsupported(what, at);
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
  const beyond = notProvided(imports, options.provided);
  // `mock.timers` of `node:test` puts a clock in place of `Date`, and on a compiled library that global stays the realm's.
  const mayReplaceDate = imports.some(({ id }) => id === "test") && words.has("mock") && words.has("timers");
  // A script of `vm` has a realm of its own, and a compiled library's cannot be made twice.
  const fitsLibrary = !mayReplaceDate && vm.text === undefined;
  const compiled =
    fitsLibrary && beyond.some(({ id, typeOnly }) => !typeOnly && id !== ALIAS)
      ? options.compiledLibrary?.()
      : undefined;
  for (const { file, place, id, ...taking } of compiled ? imports : beyond) {
    take(id, taking);
    if (typeof place === "string") {
      append(file, place, moduleFile(id));
      continue;
    }
    const start = place.end - place.text.length - 1;
    files[file] = files[file]!.slice(0, start) + withoutScheme(place.text) + files[file]!.slice(place.end - 1);
    resolutions[file] = { ...resolutions[file], [withoutScheme(place.text)]: moduleFile(id) };
  }
  if (taken.size === 0) return program;
  if (uses.has(PROCESS)) for (const [id, members] of namedBuiltins(loaded, options)) addUse(uses, id, members);
  const library = isCommand ? WASI_LIBRARY : SHIPPED_LIBRARY;
  // A self-contained module supplies its own exports and needs no Node loader.
  const standalone = (id: string, text: string) => {
    files[moduleFile(id)] = text;
    uses.delete(id);
    taken.delete(id);
  };
  // One side effect per realm, not a local const. A write through one spelling must be seen through the other.
  const alias = taken.has(ALIAS);
  if (alias) standalone(ALIAS, "globalThis.global = globalThis; export {};");
  // The lean server waits for connections through the system.
  const http = isCommand && !compiled ? uses.get(HTTP) : undefined;
  const sources = http ? sourcesOf(loaded) : [];
  if (http && isLeanEnough(http, uses.keys(), sources)) {
    const hasNodesBuffer = taken.get(BUFFER)?.ofGlobalObject.has("Buffer") || !isLeanBufferEnough(uses, sources);
    if (hasNodesBuffer)
      take(BUFFER, { members: new Set(["Buffer"]), names: ["Buffer"], whole: false, typeOnly: false });
    else if (taken.has(BUFFER)) standalone(BUFFER, leanBufferModule(taken.get(BUFFER)!.names));
    Object.assign(files, leanHttpFiles(library, hasNodesBuffer));
    standalone(HTTP, leanHttpModule([...http, ...taken.get(HTTP)!.names]));
  }
  if (vm.text !== undefined) {
    standalone(SCRIPTS_VM, vm.text);
    if (uses.has("vm")) addUse(uses, "vm", USED_BESIDE);
  }
  for (const [id, module] of taken) files[moduleFile(id)] = moduleText(id, module);
  let onCompiledLibrary: ProgramFiles["onCompiledLibrary"];
  if (uses.size > 0) {
    const ofProcess = uses.get(PROCESS);
    if (ofProcess !== undefined && ofProcess !== "all" && (ofProcess.has("stdout") || ofProcess.has("stderr")))
      addUse(uses, PROCESS, readEmitterMethods(loaded));
    const ownProcess = isCommand ? commandProcess(uses) : undefined;
    const taking = new Map(uses);
    for (const [id, members] of ownProcess?.modules ?? []) addUse(taking, id, members);
    const text = libraryText(library, taking, (name) => words.has(name), ownProcess?.parts);
    // Each of these calls Node's timers, also in a file that runs before the first import of a module of Node.
    if (ownProcess)
      for (const file of Object.keys(loaded))
        if (readsTimers(file, loaded[file]!)) append(file, "import", LIBRARY_FILE);
    const setUp = ownProcess?.setUp(library, "load") ?? privateFileSetup(options.privateFs);
    if (compiled) onCompiledLibrary = { library: compiled, setsUpProcess: setUp !== "" };
    files[LIBRARY_FILE] = `// @ts-nocheck\nconst load = (${text})([], "/");\n${setUp}export { load };\n`;
  }
  const onGlobalObject = GLOBALS.map(({ name }) => name).filter((name) =>
    [...taken.values()].some(({ ofGlobalObject }) => ofGlobalObject.has(name)),
  );
  if (alias) onGlobalObject.push("global");
  return { files, resolutions, onGlobalObject, onCompiledLibrary };
}
