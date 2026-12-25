// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9513) Runs the examples of a package in Node and looks at the operands of each operation that needs to know a type:
 * how often it runs, and whether its operands always have the same type. Where they do and the compiler decides anew
 * each time, it could have guessed.
 */
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PreparedBenchmarkBinary, PreparedBenchmarkProgram } from "../../src/benchmarks/prepared-compile.ts";
import { normalizeMultiFileName } from "../../src/checker/multi-file-paths.ts";
import { typedOperations } from "../../src/compiler/typed-operations.ts";
import { proofCounts, type TypeProof } from "../../src/ir/text/type-proofs.ts";
import { isNodeLibraryFile } from "../../src/node-library/shipped-modules.ts";
import { isStoreTarget } from "../../src/shared/binding-writes.ts";
import { ts } from "../../src/ts-api.ts";
import { INSTALL } from "../npm-corpus/program.mts";
import { type Wrap, wrappedSource } from "../lib/wrapped-source.mts";
import { callModule, ENTRY, exampleRequests, type ModuleExports, type PackageModule } from "./program.mts";

type Operation = NonNullable<PreparedBenchmarkBinary["reported"]>["operations"][number];
type Counts = Record<TypeProof, number>;

export interface ObservedTypes {
  /** The operations of the source, each counted once. */
  readonly types: Counts;
  /** The same operations, each counted as often as the examples run it. */
  readonly runs: Counts;
  /** The dynamic operations that ran at least twice, and those of them whose operands never changed their type. */
  readonly repeated: number;
  readonly guessable: number;
}

/** What has to stay the same for a guess to hold: the fields of an object, the function that is called, or the type. */
type Aspect = "fields" | "function" | "type";

interface Seen {
  runs: number;
  readonly types: unknown[];
  isStable: boolean;
}

const OBSERVE = "__observe";

const prototypes = new WeakMap<object, number>();
let prototypeCount = 0;
function prototypeId(prototype: object | null): number {
  if (prototype === null) return 0;
  const id = prototypes.get(prototype) ?? ++prototypeCount;
  prototypes.set(prototype, id);
  return id;
}

function typeOf(value: unknown, aspect: Aspect): unknown {
  if (value === null) return "null";
  if (typeof value === "function" && aspect === "function") return value;
  if (typeof value !== "object" || aspect !== "fields") return typeof value;
  const prototype = prototypeId(Object.getPrototypeOf(value));
  const isList = Array.isArray(value) || ArrayBuffer.isView(value);
  return isList ? prototype : `${prototype} ${Object.keys(value).join()}`;
}

function aspectOf(node: ts.Node, operand: ts.Expression): Aspect {
  const { parent } = operand;
  const isObject =
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === operand;
  if (isObject) return "fields";
  return ts.isCallExpression(node) || ts.isNewExpression(node) ? "function" : "type";
}

/** Whether a call around `operand` leaves the program as it is. In `a?.b.c`, `a?.b` can end the whole chain. */
function canWrap(operand: ts.Expression): boolean {
  const { parent, kind } = operand;
  const isInChain = ts.isOptionalChain(parent) && !parent.questionDotToken && ts.isOptionalChain(operand);
  const isEval = ts.isIdentifier(operand) && operand.text === "eval";
  return !isInChain && !isEval && kind !== ts.SyntaxKind.SuperKeyword && kind !== ts.SyntaxKind.PrivateIdentifier;
}

/** The wraps that show the operands of one operation; what it reads and writes shows in its own value. */
function wrapsOf(node: ts.Node, operands: readonly ts.Expression[], index: number): Wrap[] {
  return operands.filter(canWrap).map((operand, place) => {
    const aspect = aspectOf(node, operand);
    const call = `${OBSERVE}(${index},${place},"${aspect}",(`;
    // Without a parenthesis in front, where it would continue the line before; only `new` needs one.
    const [open, close] = ts.isNewExpression(node) ? ["(", ")"] : ["", ""];
    return { node: isStoreTarget(operand) ? node : operand, before: open + call, after: `))${close}` };
  });
}

/** A file of the program has an address of its own, so that Node does not take the module it may have loaded before. */
const addressOf = (file: string): string => `${pathToFileURL(join(INSTALL, file)).href}?observed`;

/** Loads a program from `sources`, and answers the exports of its file `entry`. */
async function load(
  { files, projectResolutions }: PreparedBenchmarkProgram,
  entry: string,
  sources: ReadonlyMap<string, string>,
): Promise<Record<string, unknown>> {
  const names = new Map(Object.keys(files).map((file) => [addressOf(file), file]));
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const from = names.get(context.parentURL ?? "");
      const file = from === undefined ? undefined : projectResolutions?.[from]?.[specifier];
      if (file !== undefined && !isNodeLibraryFile(normalizeMultiFileName(file)))
        return { url: addressOf(file), shortCircuit: true };
      // One of Node's modules, whose name the compiler spells `node|path`.
      return next(specifier.replace(/^node\|/, "node:"), context);
    },
    load(url, context, next) {
      const file = names.get(url);
      return file === undefined
        ? next(url, context)
        : { format: "module", source: sources.get(file)!, shortCircuit: true };
    },
  });
  try {
    return await import(addressOf(entry));
  } finally {
    hooks.deregister();
  }
}

const placeOf = ({ file, line, column, end }: Omit<Operation, "proof">): string =>
  `${normalizeMultiFileName(file)}:${line}:${column}:${end}`;

/** The files with their operations wrapped, each known by its index in `operations`. */
function observedSources(
  files: Readonly<Record<string, string>>,
  operations: readonly Operation[],
): ReadonlyMap<string, string> {
  const indexes = new Map(operations.map((operation, index) => [placeOf(operation), index]));
  return new Map(
    Object.entries(files).map(([file, text]) => {
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const wraps = typedOperations(source).flatMap(({ node, operands }) => {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart());
        const index = indexes.get(placeOf({ file, line: line + 1, column: character + 1, end: node.end }));
        return index === undefined ? [] : wrapsOf(node, operands, index);
      });
      return [file, wrappedSource(text, wraps)];
    }),
  );
}

/** `wrapper` is the module that carries the calls, and no part of the package. */
export async function observedTypes(
  pkg: PackageModule,
  program: PreparedBenchmarkProgram,
  reported: readonly Operation[],
  wrapper: string,
): Promise<ObservedTypes> {
  const operations = reported.filter(({ file }) => file !== wrapper && file !== ENTRY);
  const seen = operations.map((): Seen => ({ runs: 0, types: [], isStable: true }));
  const observe = (index: number, place: number, aspect: Aspect, value: unknown): unknown => {
    const operation = seen[index]!;
    if (place === 0) operation.runs++;
    if (operation.isStable) {
      const type = typeOf(value, aspect);
      operation.isStable = (operation.types[place] ??= type) === type;
    }
    return value;
  };
  Object.assign(globalThis, { [OBSERVE]: observe });
  const entry = Object.keys(program.files).find((file) => normalizeMultiFileName(file) === wrapper)!;
  const exports = await load(program, entry, observedSources(program.files, operations));
  for (const request of exampleRequests(pkg)) callModule(exports as ModuleExports, request);
  const repeated = operations
    .map(({ proof }, index) => ({ proof, ...seen[index]! }))
    .filter(({ proof, runs }) => proof === "dynamic" && runs > 1);
  return {
    types: proofCounts(operations),
    runs: proofCounts(operations.map(({ proof }, index) => ({ proof, count: seen[index]!.runs }))),
    repeated: repeated.length,
    guessable: repeated.filter(({ isStable }) => isStable).length,
  };
}
