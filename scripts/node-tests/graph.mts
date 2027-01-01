// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The modules one of Node's tests loads, from the compiler's own resolver: the program to compile, the modules js2 does
 * not provide, and what a clean finish of the program would leave unproven.
 */
import { readFileSync, realpathSync } from "node:fs";
import { builtinModules, createRequire, isBuiltin as isNodeModule } from "node:module";
import { totalmem } from "node:os";
import { resolve, sep } from "node:path";

import type { ProjectModuleResolutions } from "../../src/checker/multi-file-paths.ts";
import { vmForRequires } from "../../src/node-library/vm-module.ts";
import { ts } from "../../src/ts-api.ts";
import { VM_FILE } from "../../src/shared/contracts/node-library-files.ts";
import { libraryFacts } from "../../src/node-library/library-file.ts";
import { keyedProjectGraph, ModuleResolver, resolveAllImports } from "../../src/resolve.ts";
import {
  commonJsProgram,
  type NodeParts,
  nodePartsOf,
  programOnNodeLibrary,
  type RequireResolution,
  type RequireTarget,
} from "../node-lib/commonjs.mts";
import { importedFile, importsCreator, type ImportLink, modulesOnNodeLibrary } from "../node-lib/es-modules.mts";
import { COMPUTED_SPECIFIER, type NodeLibrary } from "../node-lib/lib-source.mts";
import { provides, unknownOfProcess } from "../node-lib/program.mts";
import { STREAM_ITER, type StartupOptions, startupOptions } from "../node-lib/startup-options.mts";
import { fixturesOf, givenFiles } from "./given-files.mts";
import { flagsOf, type ModuleReference, sourceFacts } from "./source-facts.mts";
import { lacksName, SEEN_AT_END, unverifiedInLibrary, unverifiedInProgram } from "./unverified.mts";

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

/** Node tries fewer extensions than the compiler. Keep lookup-only results inside the same checkout. */
function nodeFilename(specifier: string, file: string, root: string): string | undefined {
  try {
    const name = realpathSync(createRequire(file).resolve(specifier));
    if (name.startsWith(root + sep)) return name;
  } catch {
    return undefined;
  }
}

const iteratorModules = new Set(["stream/iter", "zlib/iter"]);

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
function doubtsOf(library: NodeLibrary, sources: readonly string[], { modules }: NodeParts): string[] {
  const unknown = sources.flatMap((file) => unknownOfProcess(library, libraryFacts(file, readFileSync(file, "utf8"))));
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
  { values }: StartupOptions,
) {
  const missing: Absent = new Map();
  const conditional: Absent = new Map();
  const unverified = new Set<string>();
  /** The files of the graph, each with what its specifiers name. */
  const files = new Map<string, Map<string, RequireResolution>>();
  /** Conditional references, followed only once everything the program always loads is known. */
  const deferred: { readonly reference: ModuleReference; readonly file: string }[] = [];
  const modules = new Map<string, ImportLink[]>();
  const withoutLoader = new Set<string>();
  const sloppy = new Set<string>();
  const imports = new Set<string>();
  const vmRequests = new Map<ts.SourceFile, ((linked: boolean) => void)[]>();
  // The host running the compiler can have different flags from this test.
  const isPublic = (name: string): boolean =>
    iteratorModules.has(moduleName(name)) ? values[STREAM_ITER] === true : isNodeModule(name);
  const isInternal = (name: string): boolean => values["--expose-internals"] === true && name.startsWith("internal/");
  const requestedFile = (name: string, file: string, required: boolean) => {
    if (name === COMPUTED_SPECIFIER) return;
    // The compiler excludes entire packages named after builtins (stream, zlib).
    // For disabled subpaths Node may still find an ordinary local package.
    if (required && iteratorModules.has(name)) return isPublic(name) ? undefined : nodeFilename(name, file, root);
    const target = resolver.resolve(name, file);
    if (target?.startsWith(root + sep) && (!required || nodeFilename(name, file, root) === target)) return target;
  };
  let usesNode = false;
  const follow = (
    { specifier, required, declaration, vmSource }: ModuleReference,
    file: string,
    absent: Absent,
  ): void => {
    const link = (target: RequireTarget) => {
      if (declaration) modules.get(file)!.push({ declaration, target });
      else if (required) files.get(file)!.set(specifier, target);
    };
    const target = declaration ? importedFile(file, specifier) : requestedFile(specifier, file, required);
    if (!declaration && !required) unverified.add(`dynamic import: ${specifier}`);
    if (target?.startsWith(root + sep)) {
      if (declaration && (target.endsWith(".json") || declaration.attributes))
        unverified.add(`unverified ES request: ${specifier}`);
      link({ file: target });
      visit(target, absent);
      if (required && modules.has(target)) unverified.add("require of an ES module");
      return;
    }
    const builtin = moduleName(specifier);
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
      creator ||
      (builtin !== "module" &&
        (required || declaration !== undefined) &&
        (isPublic(specifier) || isInternal(specifier)) &&
        provides(library, builtin));
    if (declaration?.attributes) unverified.add(`import attributes on ${specifier}`);
    if (provided) {
      link({ builtin });
      if (declaration && !creator) imports.add(builtin);
    }
    usesNode ||= provided;
    absent.set(builtin, provided && absent.get(builtin) !== false);
  };
  const visit = (file: string, absent: Absent): void => {
    if (files.has(file)) return;
    const resolved = new Map<string, RequireResolution>();
    files.set(file, resolved);
    if (file.endsWith(".json")) return;
    const facts = sourceFacts(file, readFileSync(file, "utf8"), fixturesOf(root));
    // Fill these first. A real require of the same name replaces the path with a loadable target.
    for (const name of facts.lookups) {
      const builtin = isPublic(name) || (isInternal(name) && library.ids().includes(name));
      const pathOnly = builtin ? name : nodeFilename(name, file, root);
      if (pathOnly === undefined) unverified.add(`${lacksName("require.resolve")} for ${JSON.stringify(name)}`);
      else resolved.set(name, { pathOnly });
    }
    if (facts.esModule) modules.set(file, []);
    else if (!facts.strict) sloppy.add(file);
    for (const reason of facts.withoutLoader) withoutLoader.add(reason);
    for (const reason of facts.unverified) unverified.add(reason);
    for (const reference of facts.references) {
      if (reference.conditional) deferred.push({ reference, file });
      else follow(reference, file, absent);
    }
  };
  visit(start, missing);
  for (const { reference, file } of deferred) follow(reference, file, conditional);
  // The vm module is compiled for the scripts that use it, never for a shared library.
  const context = modules.size === 0 && vmRequests.size ? vmForRequires([...vmRequests.keys()]) : undefined;
  const vm = context?.source;
  for (const requests of vmRequests.values()) for (const request of requests) request(!!vm);
  if (context) checkScripts(context.scripts, unverified);
  const nodeEntry = modules.has(start) && usesNode && provides(library, "process");
  if (nodeEntry) {
    imports.add("process");
    // ES evaluation can reject even if the source never reads a global. As for Node globals,
    // the timers module selects Node's own task queues and installs its rejection listener.
    if (provides(library, "timers") && library.file(TASK_QUEUES, true)) imports.add("timers");
  }
  if (nodeEntry || vm) {
    // The ES start module wraps these functions in strict code.
    for (const file of sloppy) unverified.add(`CommonJS file without a strict directive: ${file}`);
  }
  const plain = modules.size > 0 && !nodeEntry;
  const namesOf = (absent: Absent): string[] =>
    [...absent].flatMap(([name, provided]) => (provided && !plain ? [] : [name]));
  const missingModules = namesOf(missing);
  const known = {
    missingModules,
    conditionalModules: namesOf(conditional).filter((name) => !missingModules.includes(name)),
    sources: [...files.keys()].filter((file) => !file.endsWith(".json")),
  };
  if (plain) for (const reason of withoutLoader) unverified.add(reason);
  return { files, modules, imports, known, unverified, plain, nodeEntry, vm };
}

/** Leave plain ES programs on their existing compiler path. Node entries share the library and entry lifecycle. */
export function loadTestGraph(entry: string, checkout: string, library: NodeLibrary): TestGraph {
  const root = realpathSync(checkout);
  const start = realpathSync(entry);
  // Without `externals` the resolver would take an npm namesake (`assert`) from js2's own node_modules.
  const externals = builtinModules.flatMap((name) => [name, `node:${name}`]);
  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone", externals });
  const { startup, unsupported } = startupOptions(flagsOf(readFileSync(start, "utf8"))?.split(/\s+/) ?? []);
  const { files, modules, imports, known, unverified, plain, nodeEntry, vm } = collectRequests(
    start,
    root,
    library,
    resolver,
    startup,
  );
  if (plain) return { ...known, linked: linkedProgram(start, root, resolver), unverified: [...unverified] };
  for (const flag of unsupported) unverified.add(`unsupported Node argument: ${flag}`);
  const parts = {
    ...nodePartsOf(library, files, startup, imports, vm),
    totalMemory: totalmem(),
    argv1: resolve(entry),
  };
  const entryKey = "./test.js";
  const given = givenFiles([...files.keys()], root);
  const doubts = [...new Set([...unverified, ...doubtsOf(library, known.sources, parts)])].filter(isUnseen(parts));
  if (nodeEntry)
    return {
      ...known,
      modules: { parts, onLibrary: () => modulesOnNodeLibrary(library, files, start, parts, given, modules) },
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
