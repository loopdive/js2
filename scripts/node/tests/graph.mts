// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The modules one of Node's tests loads, from the compiler's own resolver: the program to compile, the modules js2 does
 * not provide, and what a clean finish of the program would leave unproven.
 */
import { readFileSync, realpathSync } from "node:fs";
import { builtinModules, isBuiltin as isNodeModule } from "node:module";
import { totalmem } from "node:os";
import * as paths from "node:path";
import { dirname, resolve, sep } from "node:path";

import type { ProjectModuleResolutions } from "../../../src/checker/multi-file-paths.ts";
import { vmForRequires } from "../../../src/node/library/vm-module.ts";
import { ts } from "../../../src/ts-api.ts";
import { VM_FILE } from "../../../src/node/contracts/node-library-files.ts";
import { libraryFacts } from "../../../src/node/library/library-file.ts";
import { parseModule } from "../../../src/resolve/module-specifiers.ts";
import { searchFunction, type SearchCall } from "../../../src/node/commonjs/cjs-search.ts";
import { specifierOf, type ModuleStatement } from "../../../src/node/library/module-statements.ts";
import type { RequestContext } from "../../../src/node/commonjs/cjs-request-values.ts";
import { HOOK_MODULES, canLinkHooks, textCandidate } from "../lib/module-hooks.mts";
import { dynamicTarget, embeddedTarget, staticFormat, missingPackage } from "./import-target.mts";
import { requestedType, requestedAttributes } from "../../../src/shared/requested-module.ts";
import type { PackageFailure } from "../../../src/node/resolve/package-errors.ts";
import { invalidRequire } from "../../../src/node/commonjs/cjs-request-error.ts";
import { keyedProjectGraph, ModuleResolver, resolveAllImports } from "../../../src/resolve.ts";
import {
  commonJsProgram,
  type NodeParts,
  nodePartsOf,
  programOnNodeLibrary,
  type RequireResolution,
  type FileOptions,
  type RequireTarget,
} from "../lib/commonjs.mts";
import {
  importedFile,
  importsCreator,
  type LinkedModule,
  type DynamicLinks,
  type DynamicTarget,
  modulesOnNodeLibrary,
  staticClosure,
} from "../lib/es-modules.mts";
import { COMPUTED_SPECIFIER, type NodeLibrary } from "../lib/lib-source.mts";
import { OUTPUT_MODULE } from "../lib/output.mts";
import { provides, unknownOfProcess } from "../lib/program.mts";
import { startupOptions, type StartupOptions } from "../lib/startup-options.mts";
import { readsWrittenModule, writtenModules, isFileRequest } from "./written-modules.mts";
import { fixturesOf, givenFiles } from "./given-files.mts";
import { exportedRequire, type ExportedRequire, forwardedLoads } from "./forwarded-requires.mts";
import { flagsOf, type ModuleReference, sourceFacts } from "./source-facts.mts";
import { deniedModule, lacksName, SEEN_AT_END, unverifiedInLibrary, unverifiedInProgram } from "./unverified.mts";

/** Node's module that counts what a program still has to do, and hears of its rejections. */
const TASK_QUEUES = "internal/process/task_queues";

/** What the compile of a test takes: its sources by key, and what each import of a source names. */
export interface TestProgram {
  readonly files: Record<string, string>;
  readonly entryKey: string;
  readonly projectResolutions: ProjectModuleResolutions;
}

/** A test without ES modules: one script, which prints how it ended (`END`). */
export interface TestScript {
  readonly parts: NodeParts;
  /** The program with Node's modules in it. */
  whole(): TestProgram;
  /** The program for a compiled library that has the modules of `parts`. */
  onLibrary(): string;
}

export interface TestGraph {
  /** One script for a CommonJS entry, a module graph for a Node ES entry. */
  readonly script?: TestScript;
  readonly modules?: { readonly parts: NodeParts; onLibrary(): TestProgram };
  readonly linked?: TestProgram;
  /** Modules without a source that every load of the program needs, in evaluation order. */
  readonly missingModules: readonly string[];
  /** Modules without a source, needed only by code that may never run: a script tells at its end whether it did. */
  readonly conditionalModules: readonly string[];
  readonly unverified: readonly string[];
  /** The JavaScript files of the graph. */
  readonly sources: readonly string[];
}

/** A Node module's name without its scheme; a missing file keeps its specifier. */
const moduleName = (specifier: string): string => specifier.replace(/^node:/, "");

/** Modules without a source in the checkout. True if the Node loader supplies every request of this name. */
type Absent = Map<string, boolean>;

/** The files of an ES module graph as the compiler links them itself. */
function linkedProgram(start: string, root: string, resolver: ModuleResolver): TestProgram {
  const { files, fileKeys, projectResolutions } = keyedProjectGraph(resolveAllImports(start, resolver), root, resolver);
  return { files, entryKey: fileKeys.get(resolver.canonicalize(start))!, projectResolutions };
}

/** What Node's files and `process` in a script, whose own files are `sources`, leave unverified. */
function doubtsOf(
  library: NodeLibrary,
  sources: ReadonlyMap<string, string>,
  { modules, builtins }: NodeParts,
): string[] {
  const streams = builtins.includes(OUTPUT_MODULE);
  const unknown = [...sources].flatMap(([file, text]) => unknownOfProcess(library, libraryFacts(file, text), streams));
  return [
    ...modules.flatMap((file) => [...unverifiedInLibrary(file)]),
    ...unknown.map((member) => `js2's process says nothing about ${member}`),
  ];
}

/** Whether nothing in a script settles the doubt `reason`: it lacks the name, or has no part of Node that hears of its end. */
function isUnseen({ globals, modules }: NodeParts): (reason: string) => boolean {
  const settled = new Set(globals.map(({ name }) => lacksName(name)));
  const hearsOfEnd = modules.some(({ id, standIn }) => id === TASK_QUEUES && !standIn);
  return (reason) => !settled.has(reason) && !(hearsOfEnd && SEEN_AT_END.has(reason));
}

/** Check code inside vm strings by the same rules as code in a test file. */
function checkScripts(scripts: readonly ts.SourceFile[], unverified: Set<string>) {
  const check = (node: ts.Node): void => {
    const reason = unverifiedInProgram(node, false);
    if (reason) unverified.add(reason);
    ts.forEachChild(node, check);
  };
  scripts.forEach(check);
}

/** Resolve ES imports and CommonJS calls independently, following each physical file once. */
function collectRequests(
  start: string,
  root: string,
  library: NodeLibrary,
  resolver: ModuleResolver,
  options: StartupOptions["values"],
) {
  const missing: Absent = new Map();
  const conditional: Absent = new Map();
  const unverified = new Set<string>();
  /** The files of the graph, each with what its specifiers name. */
  const files = new Map<string, Map<string, RequireResolution> & FileOptions>();
  const searches = new Map<string, readonly SearchCall[]>();
  const directories = new Set([root]);
  /** Conditional references, followed only once everything the program always loads is known. */
  const deferred: { readonly reference: ModuleReference; readonly file: string }[] = [];
  const modules = new Map<string, LinkedModule>();
  const dynamic: DynamicLinks = new Map();
  let requiresES = false;
  let hooks = false;
  let metaResolve = false;
  const alternate = new Set<ModuleStatement>();
  const withoutLoader = new Set<string>();
  const sloppy: FileOptions[] = [];
  const imports = new Set<string>();
  const vmRequests = new Map<ts.SourceFile, ((linked: boolean) => void)[]>();
  const isBuiltin = (specifier: string): boolean =>
    isNodeModule(specifier) || (options["--expose-internals"] === true && specifier.startsWith("internal/"));
  // A provably invalid CommonJS name has a complete answer at the call site.
  // Never clear a missing implementation or an unresolved ES import this way.
  const linkFailure = (name: string, file: string): boolean => {
    const invalid = invalidRequire(name);
    if (!invalid) return false;
    files.get(file)!.set(name, { invalid });
    return true;
  };
  const nodeFilename = (
    specifier: string,
    file: string,
    bases?: string[],
    reject?: (failure: PackageFailure) => void,
  ) => {
    if (isNodeModule(specifier) || file.startsWith("data:")) return;
    if (
      bases &&
      bases.some(
        (dir) =>
          (dir !== root && !dir.startsWith(root + sep)) ||
          (specifier.startsWith(".") && !resolve(dir, specifier).startsWith(root + sep)),
      )
    )
      return;
    const target = resolver.lookupRequire(specifier, file, bases, reject);
    if (target) return target.startsWith(root + sep) ? target : undefined;
    if (
      specifier.startsWith("internal/") ||
      specifier.startsWith("#") ||
      (specifier.startsWith(".") && !resolve(dirname(file), specifier).startsWith(root + sep))
    )
      return;
    return target;
  };
  // Inference probes only see filenames. Actual calls also retain a proven
  // package rejection, distinct from a miss with the caller's require stack.
  const requestedFile = (name: string, file: string) => {
    let rejected: PackageFailure | undefined;
    const target = nodeFilename(name, file, undefined, (failure) => {
      rejected = failure;
    });
    if (rejected) return { failure: rejected };
    if (target === null)
      files
        .get(file)!
        .set(name, { invalid: { code: "MODULE_NOT_FOUND", message: "Cannot find module '" + name + "'" } });
    return target;
  };
  const reads = new Set<string>();
  const builders = new Map<string, ReturnType<typeof parseModule>>();
  const requests: RequestContext = {
    paths,
    cwd: root,
    filename: (file) => (file.startsWith("data:") ? undefined : file),
    resolve: (file, name, dirs) => (isNodeModule(name) ? name : (nodeFilename(name, file, dirs) ?? undefined)),
    readJson: (file, name) => {
      const target = nodeFilename(name, file);
      return target?.endsWith(".json") ? readFileSync(target, "utf8") : undefined;
    },
    source: (file, name) => {
      const target = nodeFilename(name, file);
      if (!target || !/\.c?js$/.test(target)) return;
      if (!builders.has(target)) builders.set(target, parseModule(target, readFileSync(target, "utf8")));
      return builders.get(target);
    },
  };
  const forwarded: ExportedRequire[] = [];
  let usesNode = false;
  // Use the same Node lookup for a literal and a computed require. A TypeScript
  // lookup can normalize away a trailing slash or choose a declaration file.
  const targetOf = ({ specifier, required, declaration, dynamic }: ModuleReference, file: string) => {
    if (declaration || dynamic) {
      // Relative ES requests are exact URLs. Bare names use the importing
      // file's package scope and the command's import conditions.
      if (!specifier || /^[./]|[:%?\\\0]/.test(specifier)) return importedFile(file, specifier, hooks && !!dynamic);
      if (specifier === COMPUTED_SPECIFIER || isBuiltin(specifier) || specifier.slice(1).includes("#")) return;
      const path = resolver.resolve(specifier, file, "esm-import");
      return path && /\.(?:[cm]?js|json)$/.test(path) ? path : undefined;
    }
    if (specifier === COMPUTED_SPECIFIER) return;
    if (!required) return resolver.resolve(specifier, file);
    const target = requestedFile(specifier, file);
    if (typeof target !== "string") return target;
    if (target && (/\.(?:c?js|json)$/.test(target) || resolver.resolve(specifier, file) === target)) return target;
  };
  const addDynamic = (call: ts.CallExpression, specifier: string, resolved: DynamicTarget) => {
    const choices = dynamic.get(call) ?? new Map<string, DynamicTarget>();
    choices.set(specifier, resolved);
    dynamic.set(call, choices);
    usesNode = true;
  };
  const follow = (ref: ModuleReference, file: string, absent: Absent): void => {
    const { specifier, required, declaration, vmSource } = ref;
    if (required && linkFailure(specifier, file)) return;
    if (ref.computed && files.get(file)!.written) return;
    const link = (target: RequireTarget) => {
      if (declaration) modules.get(file)!.requests.push({ declaration, target });
      else if (required) files.get(file)!.set(specifier, target);
    };
    if ((declaration || ref.dynamic) && /^data:/i.test(specifier)) {
      const arg = declaration?.moduleSpecifier ?? ref.dynamic?.arguments[0];
      const result = arg && embeddedTarget(specifier, arg);
      if (!result || (!ref.dynamic && "code" in result) || !provides(library, "process")) {
        unverified.add(`unverified ES request: ${specifier}`);
        return;
      }
      if (ref.dynamic) addDynamic(ref.dynamic, specifier, result);
      if ("file" in result) {
        usesNode = true;
        link({ file: result.file });
        if (result.source !== undefined) visit(result.file, absent, result.source);
      }
      return;
    }
    // A data URL has no directory or package scope.
    if (file.startsWith("data:") && (required || (!isBuiltin(specifier) && !/^file:\/\/\//.test(specifier)))) {
      unverified.add(`unsupported request from data URL: ${specifier}`);
      return;
    }
    const builtin = moduleName(specifier);
    if (
      ref.dynamic &&
      !hooks &&
      requestedAttributes(ref.dynamic.arguments[0]!, true)?.length === 0 &&
      provides(library, "process")
    ) {
      if (isNodeModule(specifier) && provides(library, builtin)) {
        imports.add(builtin);
        addDynamic(ref.dynamic, specifier, { builtin });
        return;
      }
      if (!isBuiltin(specifier)) {
        const failure = missingPackage(resolver, root, file, specifier);
        if (failure) return addDynamic(ref.dynamic, specifier, failure);
      }
    }
    const target = targetOf(ref, file);
    if (target && typeof target === "object") {
      files.get(file)!.set(specifier, target);
      return;
    }
    if (ref.dynamic && target?.startsWith(root + sep) && provides(library, "process")) {
      if (hooks && textCandidate(target)) {
        if (["javascript", "text"].includes(requestedType(ref.dynamic.arguments[0]!)))
          addDynamic(ref.dynamic, specifier, { file: target });
        else unverified.add(`unverified ES request: ${specifier}`);
        return;
      }
      const resolved = dynamicTarget(target, ref.dynamic);
      if (resolved) {
        if ("file" in resolved) visit(resolved.file, absent);
        addDynamic(ref.dynamic, specifier, resolved);
        return;
      }
    }
    if (!declaration && !required) unverified.add(`dynamic import: ${specifier}`);
    if (target?.startsWith(root + sep)) {
      if (declaration) {
        const format = staticFormat(target, declaration, hooks);
        if (!format) unverified.add(`unverified ES request: ${specifier}`);
        else if (format === "json") usesNode = true;
        else if (format === "hook") alternate.add(declaration);
      }
      if (required && options["--require-module"] === false) {
        const denied = deniedModule(target);
        if (denied) {
          imports.add("internal/errors");
          usesNode = true;
          link({ file: target, denied });
          return;
        }
      }
      link({ file: target });
      visit(target, absent);
      const module = required && modules.get(target);
      if (module) {
        module.required = true;
        requiresES = true;
      }
      return;
    }
    // Retain the graph's missing-module inventory. When a conditional
    // load does run, throw the guest error with the calling module's stack.
    if (required && target === null && !isBuiltin(specifier)) {
      if (files.get(file)!.written && isFileRequest(specifier)) return;
    }
    if (vmSource) {
      const requests = vmRequests.get(vmSource) ?? [];
      requests.push((linked) => {
        if (linked) link({ builtin });
        else absent.set(builtin, false);
      });
      vmRequests.set(vmSource, requests);
      return;
    }
    const creator = builtin === "module" && declaration !== undefined && importsCreator(declaration);
    const provided =
      creator || ((required || declaration !== undefined) && isBuiltin(specifier) && provides(library, builtin));
    if (declaration?.attributes) unverified.add(`import attributes on ${specifier}`);
    if (provided) {
      link({ builtin });
      if (declaration && !creator) imports.add(builtin);
    }
    usesNode ||= provided;
    absent.set(builtin, provided && absent.get(builtin) !== false);
  };
  const lookups = (file: string, names: ReadonlySet<string>) => {
    const resolved = files.get(file)!;
    // A lookup must never replace a loadable target, even when discovered later.
    for (const name of names) {
      if (resolved.has(name) || linkFailure(name, file)) continue;
      const builtin = isNodeModule(name) || (isBuiltin(name) && library.ids().includes(name));
      const pathOnly = builtin ? name : requestedFile(name, file);
      if (pathOnly === null) continue;
      if (pathOnly === undefined) unverified.add(`${lacksName("require.resolve")} for ${JSON.stringify(name)}`);
      else resolved.set(name, typeof pathOnly === "string" ? { pathOnly } : pathOnly);
    }
  };
  const visit = (file: string, absent: Absent, embedded?: string): void => {
    if (files.has(file)) return;
    const resolved: Map<string, RequireResolution> & FileOptions = new Map();
    files.set(file, resolved);
    if (embedded === undefined && file.endsWith(".json")) return;
    const facts = sourceFacts(file, embedded ?? readFileSync(file, "utf8"), requests, fixturesOf(root));
    metaResolve ||= facts.metaResolve;
    if (!hooks && (facts.metaResolve || facts.registerHooks) && canLinkHooks(library)) {
      hooks = true;
      usesNode = true;
    }
    if (readsWrittenModule(facts) && provides(library, "fs")) {
      const written = writtenModules(library, facts.writes);
      if (written) {
        resolved.written = written;
        imports.add("path");
        usesNode = true;
      }
    }
    if (facts.computedLookup && facts.writes.size && !resolved.written) unverified.add(lacksName("require.resolve"));
    lookups(file, facts.lookups);
    if (facts.runtimeLookup) {
      if (provides(library, "module")) {
        imports.add("module");
        usesNode = true;
        resolved.runtimeLookup = true;
      } else unverified.add(lacksName("require.resolve"));
    }
    if (facts.searches.length) searches.set(file, facts.searches);
    for (const dir of facts.changes)
      for (const base of [...directories]) {
        if (directories.size >= 64) break;
        const next = resolve(base, dir);
        if (next.startsWith(root + sep)) directories.add(next);
      }
    for (const read of facts.reads) reads.add(read);
    builders.set(file, facts.source);
    if (facts.esModule) modules.set(file, { source: facts.source, requests: [] });
    else {
      if (!facts.strict) sloppy.push(resolved);
      const factory = exportedRequire(facts.source, requests);
      if (factory) forwarded.push(factory);
    }
    for (const reason of facts.withoutLoader) withoutLoader.add(reason);
    for (const reason of facts.unverified) unverified.add(reason);
    for (const reference of facts.references) {
      if (reference.conditional) deferred.push({ reference, file });
      else follow(reference, file, absent);
    }
  };
  visit(start, missing);
  // A forwarded call can discover another consumer, including one in a
  // conditional branch. Stop when no new requests remain.
  do {
    for (const { reference, file } of deferred) follow(reference, file, conditional);
    if (!forwarded.length) break;
    deferred.length = 0;
    for (const request of forwardedLoads(forwarded, files, modules, builders)) deferred.push(request);
  } while (deferred.length);
  for (const { wrapper } of forwarded) {
    const { parent, lookups: names, searches: calls } = wrapper;
    lookups(parent, names);
    if (calls.length) searches.set(parent, [...(searches.get(parent) ?? []), ...calls]);
  }
  for (const [file, calls] of searches) {
    for (const key of ["search", "lookupPaths"] as const) {
      if (key === "lookupPaths" && files.get(file)!.runtimeLookup) continue;
      const selected = calls.filter((c) => (c.lists !== undefined) === (key === "search"));
      if (!selected.length) continue;
      const code = searchFunction(selected, file, [...directories], (id, dirs) => nodeFilename(id, file, dirs));
      if (code) files.get(file)![key] = code;
      else unverified.add(lacksName("require.resolve"));
    }
  }
  // The vm module is compiled for the scripts that use it, never for a shared library.
  const context = modules.size === 0 && vmRequests.size ? vmForRequires([...vmRequests.keys()]) : undefined;
  const vm = context?.source;
  for (const requests of vmRequests.values()) for (const request of requests) request(!!vm);
  if (context) checkScripts(context.scripts, unverified);
  const nodeEntry =
    (requiresES || ((modules.has(start) || dynamic.size > 0) && usesNode)) && provides(library, "process");
  // Only dependencies linked on a dynamic import go through the guest hooks.
  if (alternate.size) {
    const eager = staticClosure(modules, start);
    for (const statement of alternate)
      if (!nodeEntry || requiresES || eager.has(statement.getSourceFile().fileName))
        unverified.add(`unverified ES request: ${specifierOf(statement)}`);
  }
  if (metaResolve && !(nodeEntry && hooks)) unverified.add(lacksName("import.meta"));
  if (requiresES && !nodeEntry) unverified.add("require of an ES module");
  if (nodeEntry) {
    imports.add("process");
    if (hooks) for (const id of HOOK_MODULES) imports.add(id);
    // ES evaluation can reject even if the source never reads a global. As for Node globals,
    // the timers module selects Node's own task queues and installs its rejection listener.
    if (provides(library, "timers") && library.file(TASK_QUEUES, true)) imports.add("timers");
  }
  // The ES and vm launchers are modules. A script launcher already gives
  // its nested functions the CommonJS file's own strictness.
  if (nodeEntry || vm) for (const record of sloppy) record.separateBody = true;
  const plain = modules.size > 0 && !nodeEntry;
  const namesOf = (absent: Absent): string[] =>
    [...absent].flatMap(([name, provided]) => (provided && !plain ? [] : [name]));
  const missingModules = namesOf(missing);
  // Keep the parsed text for global and process checks. Only disk files
  // participate in CommonJS lookup, require.cache and fixture reads.
  const texts = new Map<string, string>();
  for (const file of files.keys()) {
    const source = builders.get(file);
    if (source) texts.set(file, source.text);
    if (file.startsWith("data:")) files.delete(file);
  }
  const known = {
    missingModules,
    conditionalModules: namesOf(conditional).filter((name) => !missingModules.includes(name)),
    sources: [...texts.keys()],
  };
  if (plain) for (const reason of withoutLoader) unverified.add(reason);
  return {
    files,
    modules,
    dynamic,
    imports,
    known,
    unverified,
    plain,
    nodeEntry,
    reads,
    vm,
    texts,
    hookLinks: hooks ? alternate : undefined,
  };
}

/** Leave plain ES programs on their existing compiler path. Node entries share the library and entry lifecycle. */
export function loadTestGraph(entry: string, checkout: string, library: NodeLibrary): TestGraph {
  const root = realpathSync(checkout);
  const start = realpathSync(entry);
  // Without `externals` the resolver would take an npm namesake (`assert`) from js2's own node_modules.
  const externals = builtinModules.flatMap((name) => [name, `node:${name}`]);
  const resolver = new ModuleResolver(root, {
    allowJs: true,
    target: "standalone",
    platform: "node",
    environment: "wasi",
    externals,
  });
  const { startup, unsupported } = startupOptions(flagsOf(readFileSync(start, "utf8"))?.split(/\s+/) ?? []);
  const { files, modules, dynamic, imports, known, unverified, plain, nodeEntry, reads, vm, texts, hookLinks } =
    collectRequests(start, root, library, resolver, startup.values);
  if (plain) return { ...known, linked: linkedProgram(start, root, resolver), unverified: [...unverified] };
  for (const flag of unsupported) unverified.add(`unsupported Node argument: ${flag}`);
  const parts = {
    ...nodePartsOf(library, files, startup, imports, vm, [...texts.values()]),
    totalMemory: totalmem(),
    argv1: resolve(entry),
  };
  const entryKey: string = "./test.js";
  const given = givenFiles([...files.keys()], root, reads);
  const doubts = [...new Set([...unverified, ...doubtsOf(library, texts, parts)])].filter(isUnseen(parts));
  if (nodeEntry)
    return {
      ...known,
      modules: {
        parts,
        onLibrary: () => modulesOnNodeLibrary(library, files, start, parts, given, modules, dynamic, hookLinks),
      },
      unverified: doubts,
    };
  return {
    ...known,
    script: {
      parts,
      whole: () => ({
        files: {
          ...(vm ? { [VM_FILE]: vm } : {}),
          [entryKey]: commonJsProgram(library, files, start, root, parts, given),
        },
        entryKey,
        projectResolutions: vm ? { [entryKey]: { "node:vm": VM_FILE } } : {},
      }),
      onLibrary: () => programOnNodeLibrary(files, start, parts, given),
    },
    unverified: doubts,
  };
}
