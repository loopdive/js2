// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9859) What the code of each npm package of a program can reach. Every package is analysed by itself, against
 * anything at all in the place of the others, so an update of one package changes no other entry.
 *
 * What the list means, and what it does not cover, is in `docs/package-reach.md`.
 */
import * as nodeCrypto from "node:crypto";
import { programTypeChecker } from "../checker/program-type-checker.js";
import { isPythonFile } from "../compiler/python-files.js";
import type { CompileOptions } from "../index.js";
import { Audit, EVERY_GLOBAL, type Finding, GLOBAL_OBJECT } from "../ir/analysis/object-flow/audit.js";
import { knownTypesWhile } from "../ir/analysis/object-flow/known-types.js";
import { auditedModules } from "../ir/analysis/object-flow/program-modules.js";
import type { Shared } from "../ir/analysis/object-flow/provenance.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import { type ResolvedProject, resolveProject } from "../project-resolution.js";
import { ts } from "../ts-api.js";
import { KINDS, type Kind, type Reach, isHostName, reachOfGlobal } from "./capabilities.js";
import { noteDirectUses, type Notes } from "./direct-uses.js";
import { isModuleRequest, isTypeScript, type LinkedPackage, linkPackage } from "./link-package.js";
import { type PackageFiles, packageFiles } from "./package-files.js";
import { notePythonUses, type PythonNotes } from "./python-uses.js";

/** Calls that the analysis follows in one package. More takes minutes for the largest ones, and finds no more. */
const MOST_CALLS = 400_000;

/** Why js2 cannot tell what the code reaches. */
export interface UnknownReach {
  readonly what: string;
  /** The first place, as `file:line`, or as `file` for TypeScript; none where it is the package as a whole. */
  readonly at?: string;
  /** How many places there are. */
  readonly places: number;
}

export interface CodeReach {
  readonly reaches: readonly Reach[];
  readonly unknown: readonly UnknownReach[];
}

export interface PackageReach extends CodeReach {
  readonly name: string;
  readonly version: string;
  /** Changes with any file of the package that is part of the program. */
  readonly digest: string;
}

/** What each npm package of the program with this entry file can reach, for a build with these options. */
export function packageReach(entryFile: string, options?: CompileOptions): PackageReach[] {
  return reachOfProject(resolveProject(entryFile, options), options?.guardKeys === true);
}

export const reachOfProject = (project: ResolvedProject, isKeyGuarded: boolean): PackageReach[] =>
  packageFiles(project).map((files) => {
    const { name, version } = files;
    return { name, version, digest: digestOf(files), ...reachOfFiles(files, isKeyGuarded) };
  });

type Files = Pick<PackageFiles, "files" | "entries">;

class Collected implements Notes, PythonNotes {
  readonly #reaches = new Set<Reach>();
  /** The places of each reason. */
  readonly #unknown = new Map<string, Set<string>>();

  /** By the paths that the analysis knows them under. */
  constructor(private readonly files: Files["files"]) {}

  reach(reach: Reach): void {
    this.#reaches.add(reach);
  }

  unknown(what: string, at?: ts.Node | { readonly file: string; readonly line: number }): void {
    const place = at && "line" in at ? `${at.file}:${at.line}` : at && this.placeOf(at);
    if (!this.#unknown.has(what)) this.#unknown.set(what, new Set());
    if (place !== undefined) this.#unknown.get(what)!.add(place);
  }

  private placeOf(node: ts.Node): string | undefined {
    const source = node.getSourceFile();
    const file = this.files.get(source.fileName)?.name;
    if (file === undefined || isTypeScript(file)) return file;
    return `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  }

  get reaches(): Reach[] {
    const rank = (reach: Reach): number => KINDS.indexOf(reach.slice(0, reach.indexOf(":")) as Kind);
    return [...this.#reaches].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
  }

  get unknowns(): UnknownReach[] {
    return [...this.#unknown].map(([what, places]) => {
      const [at] = places;
      return { what, ...(at === undefined ? {} : { at }), places: Math.max(places.size, 1) };
    });
  }
}

/** What the code of one package reaches, which can also be files that are on no disk. */
export function reachOfFiles({ files, entries }: Files, isKeyGuarded: boolean): CodeReach {
  const notes = new Collected(files);
  const all = [...files];
  const python = all.filter(([path]) => isPythonFile(path)).map(([, file]) => file);
  const linked = linkPackage({
    files: new Map(all.filter(([path]) => !isPythonFile(path))),
    // Python calls what it imports with values that this analysis does not follow.
    entries: new Set([...entries, ...python.flatMap((file) => notePythonUses(file, notes))]),
  });
  for (const file of linked.files.values()) noteDirectUses(file, notes);
  noteFindings(linked, isKeyGuarded, notes);
  return { reaches: notes.reaches, unknown: notes.unknowns };
}

function digestOf({ files, aliases }: PackageFiles): string {
  const hash = nodeCrypto.createHash("sha256");
  const texts = [...files.values()].map(({ name, text }) => JSON.stringify([name, text]));
  for (const text of [...texts, ...aliases].sort()) hash.update(text);
  return hash.digest("hex");
}

/** What the code reaches through values: by the global object, by a prototype, or by running a text. */
function noteFindings(
  { program, sources, entry, sloppy }: LinkedPackage,
  isKeyGuarded: boolean,
  notes: Collected,
): void {
  const audit = new Audit(isKeyGuarded, isHostName);
  const checker = programTypeChecker(program);
  const modules = auditedModules(sources, checker, createModuleExports(checker, sources), sloppy);
  if (!knownTypesWhile(() => () => true, entry, checker, { audit, modules, mostCalls: MOST_CALLS }))
    notes.unknown("the package is too large to follow its values");
  for (const finding of audit.findings) noteFinding(finding, notes);
}

function noteFinding(finding: Finding, notes: Collected): void {
  const { kind, at } = finding;
  // `direct-uses.ts` lists what is used by its name (`use`), also in code that is never reached.
  if (kind === "code" && !isModuleRequest(at)) notes.unknown("runs a text as code", at);
  else if (kind === "reach") noteReached(finding.name, at, notes);
  else if (kind === "pass") {
    const what = onlyPath(finding.of) ?? "an object that others may use too";
    notes.unknown(`hands ${what} to code that js2 does not see`, at);
  } else if (kind === "change") {
    const path = onlyPath(finding.of);
    if (path === undefined) notes.unknown("may change an object that others use too", at);
    else notes.reach(changeOf(path, finding.key));
  }
}

function noteReached(name: string, at: ts.Node, notes: Collected): void {
  if (name === EVERY_GLOBAL) notes.unknown("uses the global object as a whole", at);
  else if (name === "process") notes.unknown("uses process as a whole", at);
  else if (name === "Function") notes.reach("code: Function");
  else for (const each of reachOfGlobal(name)) notes.reach(each);
}

/** The one object of the language that it is. One of several is a guess of the analysis, and no list of them is honest. */
const onlyPath = ({ builtIns, from }: Shared): string | undefined =>
  builtIns.length === 1 && from.length === 0 ? builtIns[0] : undefined;

function changeOf(path: string, key: string | undefined): Reach {
  if (path === GLOBAL_OBJECT) return `globals: sets ${key ?? "any"}`;
  return `built-ins: changes ${path}${key === undefined ? "" : key.startsWith("[") ? key : `.${key}`}`;
}
