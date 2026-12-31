// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9655) Keeps the objects of boxes apart that share one memory. A box is one file, or a group of files such as a
 * package. Where a box changes an object that another one made, that other box has handed it over for good, or gets
 * its own copy where the object crosses. What neither covers is an error.
 *
 * It counts on `freezeBuiltIns` and `guardKeys`: without them a box can change what all of them use.
 */
import type * as TS from "typescript";
import { analyzeMultiSource } from "../../checker/index.js";
import { BoxAudit, type ForeignChange } from "../../ir/analysis/object-flow/box-audit.js";
import { type KnownTypes, knownTypes } from "../../ir/analysis/object-flow/known-types.js";
import { objectsOf } from "../../ir/analysis/object-flow/known.js";
import type { AbstractObject } from "../../ir/analysis/object-flow/objects.js";
import { programModules } from "../../ir/analysis/object-flow/program-modules.js";
import { createModuleExports } from "../../ir/modules/module-export-resolution.js";
import { ts } from "../../ts-api.js";
import { type BoxOf, carries, type Crossing, crossingsOf, notCopied } from "./crossings.js";
import { withDefaultName } from "./default-names.js";
import { isHandedOver } from "./handover.js";
import { copierOf, isCopier, withCopies } from "./insert-copies.js";
import { sharedNamespaces } from "./namespaces.js";

export interface SharedMemoryOptions {
  /** Names the box of a file. Without it, every file has its own. */
  boxOf?: (file: string) => string;
  /** An object that would have to be copied is an error. */
  refusesCopies?: boolean;
}

/** A place in the sources, which the change of an object made necessary. */
export interface Place {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export interface KeptApart {
  /** The sources to compile, with the copies in them. */
  readonly files: Record<string, string>;
  readonly copies: readonly Place[];
  /** Where a box changes an object that was handed over to it. */
  readonly handedOver: readonly Place[];
}

type Files = Readonly<Record<string, string>>;

export function keepObjectsApart(
  sources: Files,
  entry: string,
  { boxOf = (file) => file, refusesCopies = false }: SharedMemoryOptions = {},
): KeptApart {
  const files = Object.fromEntries(Object.entries(sources).map(([file, text]) => [file, withDefaultName(file, text)]));
  const boxes = new Map<string, string>();
  const boxOfFile = (file: string): string => boxes.get(file) ?? boxOf(file);
  const program = new Program(files, entry, boxOfFile);
  const { copies, handedOver, changes } = program.decide();
  if (copies.length === 0 && changes.length > 0) throw refusal(changes, "changes an object of another box");
  if (copies.length === 0) return { files, copies: [], handedOver: handedOver.map(placeOf) };

  for (const crossing of copies) {
    const reason = refusesCopies ? "an object that both boxes use" : notCopied(crossing);
    if (reason) throw refusal([crossing.value], `gives another box ${reason}, which that box changes`);
  }
  const copied = withCopies(files, copies, boxes);
  const left = new Program(copied, entry, boxOfFile).decide();
  const remaining = [...left.changes, ...left.copies.map(({ value }) => value)];
  if (remaining.length > 0) throw refusal(remaining, "changes an object of another box, and a copy does not help");
  return { files: copied, copies: copies.map(({ value }) => placeOf(value)), handedOver: handedOver.map(placeOf) };
}

interface Decision {
  readonly copies: readonly Crossing[];
  readonly handedOver: readonly TS.Node[];
  /** Where a box changes an object that does not come to it in a call. */
  readonly changes: readonly TS.Node[];
}

class Program {
  readonly #audit: BoxAudit;
  readonly #known: KnownTypes;
  readonly #boxOf: BoxOf;
  readonly #expressions: readonly TS.Expression[];
  /** Where the code has each object. */
  #uses?: Map<AbstractObject, TS.Expression[]>;

  constructor(files: Files, entry: string, boxOf: (file: string) => string) {
    const options = { allowJs: true, skipSemanticDiagnostics: true };
    const { sourceFiles: sources, entryFile, checker } = analyzeMultiSource({ ...files }, entry, undefined, options);
    const exports = createModuleExports(checker, sources);
    const modules = programModules({ sources, entry: entryFile, isScript: false }, checker, exports);
    if (!modules) throw new Error(`Cannot keep the objects of ${entry} apart: it asks for code that is not known`);
    this.#boxOf = (node) => boxOf(copierOf(node) ?? node.getSourceFile().fileName);
    this.#audit = new BoxAudit(this.#boxOf);
    const isForeign = (module: TS.Expression | undefined, node: TS.Node): boolean =>
      this.#boxOf(exports.moduleOf(module) ?? node) !== this.#boxOf(node);
    const spaces = sources.flatMap((source) => sharedNamespaces(source, isForeign));
    if (spaces.length > 0) throw refusal(spaces, "gives a box all of a file as a namespace: name what it needs");
    const assumptions = { isCompiled: true, isScript: false, modules, guardsKeys: true, audit: this.#audit };
    this.#known = knownTypes(entryFile, checker, assumptions);
    this.#expressions = sources.flatMap(expressionsIn);
  }

  decide(): Decision {
    const crossings = crossingsOf(this.#expressions, this.#known, this.#boxOf);
    const copies = new Set<Crossing>();
    const handedOver: TS.Node[] = [];
    const changes: TS.Node[] = [];
    // The copying function reads objects of every box, and changes none.
    for (const change of this.#audit.changes.filter(({ at }) => !isCopier(at.getSourceFile().fileName))) {
      if (change.isHidden) {
        changes.push(change.at);
        continue;
      }
      const box = this.#boxOf(change.at);
      const objects = new Set([...change.objects].filter((object) => !this.#isHandedOver(object, box)));
      if (objects.size === 0 && change.boxes === 0) {
        handedOver.push(change.at);
        continue;
      }
      const here = crossings.filter((crossing) => crossing.to === box && carries(crossing, objects, change.boxes));
      if (here.length === 0) changes.push(change.at);
      for (const crossing of here) copies.add(crossing);
    }
    return { copies: [...copies], handedOver, changes };
  }

  #usesOf(object: AbstractObject): readonly TS.Expression[] {
    if (!this.#uses) {
      this.#uses = new Map();
      for (const each of this.#expressions)
        for (const used of objectsOf(this.#known.expression(each))) {
          if (!this.#uses.has(used)) this.#uses.set(used, []);
          this.#uses.get(used)!.push(each);
        }
    }
    return this.#uses.get(object) ?? [];
  }

  #isHandedOver(object: AbstractObject, box: string): boolean {
    return isHandedOver(object, this.#usesOf(object), {
      known: this.#known,
      isOwn: (node) => (this.#audit.ownersOf(object) & this.#audit.bitOf(node)) !== 0,
      isTaker: (node) => this.#boxOf(node) === box,
    });
  }
}

function expressionsIn(source: TS.SourceFile): TS.Expression[] {
  const found: TS.Expression[] = [];
  const visit = (node: TS.Node): void => {
    if (ts.isExpression(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function placeOf(node: TS.Node): Place {
  const source = node.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(node.getStart());
  return { file: source.fileName, line: line + 1, text: node.getText() };
}

function refusal(nodes: readonly TS.Node[], reason: string): Error {
  const places = nodes.map(placeOf).map(({ file, line, text }) => `${file}:${line}: ${text} ${reason}`);
  return new Error([...new Set(places)].join("\n"));
}
