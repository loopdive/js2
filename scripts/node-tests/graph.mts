// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The modules one of Node's tests loads, from the compiler's own resolver: the program to compile, the modules js2 does
 * not provide, and what a clean finish of the program would leave unproven.
 */
import { readFileSync, realpathSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { sep } from "node:path";

import type { ProjectModuleResolutions } from "../../src/checker/multi-file-paths.ts";
import { keyedProjectGraph, ModuleResolver, resolveAllImports } from "../../src/resolve.ts";
import { commonJsProgram, type RequireTarget } from "../node-lib/commonjs.mts";
import { COMPUTED_SPECIFIER, type NodeLibrary } from "../node-lib/lib-source.mts";
import { libraryFiles } from "../../src/node-library/library-text.ts";
import { provides } from "../node-lib/program.mts";
import { type ModuleReference, sourceFacts } from "./source-facts.mts";
import { unverifiedInLibrary } from "./unverified.mts";

/** What the compile of a test takes: its sources by key, and what each import of a source names. */
export interface TestProgram {
  readonly files: Record<string, string>;
  readonly entryKey: string;
  readonly projectResolutions: ProjectModuleResolutions;
}

export interface TestGraph {
  readonly program: TestProgram;
  /** Modules without a source that every load of the program needs, in evaluation order. */
  readonly missingModules: readonly string[];
  /** Modules without a source, needed only by code that may never run. */
  readonly conditionalModules: readonly string[];
  readonly unverified: readonly string[];
  /** The JavaScript files of the graph. */
  readonly sources: readonly string[];
}

/** Whether Node's `require(specifier)` in `file` loads `target`: the compiler's resolver tries more extensions. */
function nodeRequires(specifier: string, file: string, target: string): boolean {
  try {
    return realpathSync(createRequire(file).resolve(specifier)) === target;
  } catch {
    return false;
  }
}

/** A Node module's name without its scheme; a missing file keeps its specifier. */
const moduleName = (specifier: string): string => specifier.replace(/^node:/, "");

/** Modules without a source in the checkout; `true` for one that a program without ES modules gets all the same. */
type Absent = Map<string, boolean>;

/** The files of an ES module graph as the compiler links them itself. */
function linkedProgram(start: string, root: string, resolver: ModuleResolver): TestProgram {
  const { files, fileKeys, projectResolutions } = keyedProjectGraph(resolveAllImports(start, resolver), root, resolver);
  return { files, entryKey: fileKeys.get(resolver.canonicalize(start))!, projectResolutions };
}

/**
 * The graph of the test at `entry`. A module is provided when the resolver finds its source inside `checkout`, or when a
 * program without ES modules requires one of Node's own that loads on js2's bindings (`scripts/node-lib`).
 */
export function loadTestGraph(entry: string, checkout: string, library: NodeLibrary): TestGraph {
  const root = realpathSync(checkout);
  const start = realpathSync(entry);
  // Without `externals` the resolver would take an npm namesake (`assert`) from js2's own node_modules.
  const externals = builtinModules.flatMap((name) => [name, `node:${name}`]);
  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone", externals });
  const missing: Absent = new Map();
  const conditional: Absent = new Map();
  const unverified = new Set<string>();
  /** The files of the graph, each with what its specifiers name. */
  const files = new Map<string, Map<string, RequireTarget>>();
  /** Conditional references, followed only once everything the program always loads is known. */
  const deferred: { readonly reference: ModuleReference; readonly file: string }[] = [];
  let esModules = false;
  const builtins = new Set<string>();
  const follow = ({ specifier, required }: ModuleReference, file: string, absent: Absent): void => {
    const target = specifier === COMPUTED_SPECIFIER ? null : resolver.resolve(specifier, file);
    if (target?.startsWith(root + sep) && (!required || nodeRequires(specifier, file, target))) {
      files.get(file)!.set(specifier, { file: target });
      visit(target, absent);
      return;
    }
    const builtin = moduleName(specifier);
    const provided =
      required && (builtins.has(builtin) || (builtinModules.includes(builtin) && provides(library, builtin)));
    if (provided) {
      files.get(file)!.set(specifier, { builtin });
      builtins.add(builtin);
    }
    absent.set(builtin, provided && absent.get(builtin) !== false);
  };
  const visit = (file: string, absent: Absent): void => {
    if (files.has(file)) return;
    files.set(file, new Map());
    if (file.endsWith(".json")) return;
    const facts = sourceFacts(file, readFileSync(file, "utf8"));
    esModules ||= facts.esModule;
    for (const reason of facts.unverified) unverified.add(reason);
    for (const reference of facts.references) {
      if (reference.conditional) deferred.push({ reference, file });
      else follow(reference, file, absent);
    }
  };
  visit(start, missing);
  for (const { reference, file } of deferred) follow(reference, file, conditional);
  const namesOf = (absent: Absent): string[] =>
    [...absent].flatMap(([name, inScripts]) => (inScripts && !esModules ? [] : [name]));
  const missingModules = namesOf(missing);
  if (!esModules)
    for (const file of libraryFiles(library, [...builtins]))
      for (const reason of unverifiedInLibrary(file)) unverified.add(reason);
  const script = { files: {} as Record<string, string>, entryKey: "./test.js", projectResolutions: {} };
  if (!esModules) script.files[script.entryKey] = commonJsProgram(library, files, start, root);
  return {
    program: esModules ? linkedProgram(start, root, resolver) : script,
    missingModules,
    conditionalModules: namesOf(conditional).filter((name) => !missingModules.includes(name)),
    unverified: [...unverified],
    sources: [...files.keys()].filter((file) => !file.endsWith(".json")),
  };
}
