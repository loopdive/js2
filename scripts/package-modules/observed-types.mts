// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9513) Runs a program in Node and looks at the operands of each operation that needs to know a type:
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
import { isNodeLibraryFile } from "../../src/shared/contracts/node-library-files.ts";
import { ts } from "../../src/ts-api.ts";
import { INSTALL } from "../npm-corpus/program.mts";
import { wrappedSource } from "../lib/wrapped-source.mts";
import { type Aspect, observedOperation } from "./observed-source.mts";

type Operation = NonNullable<PreparedBenchmarkBinary["reported"]>["operations"][number];
type Counts = Record<TypeProof, number>;

export interface ObservedTypes {
  /** The operations of the source, each counted once. */
  readonly types: Counts;
  /** The same operations, each counted as often as the examples run it. */
  readonly runs: Counts;
  /**
   * The dynamic operations that ran at least twice and showed all their operands, and those of them whose operands
   * never changed their type.
   */
  readonly repeated: number;
  readonly guessable: number;
}

interface Seen {
  runs: number;
  readonly types: unknown[];
  isStable: boolean;
  /** Whether all was seen that a guess would depend on. */
  isComplete: boolean;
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
  if ((typeof value !== "object" && typeof value !== "function") || aspect !== "fields") return typeof value;
  const prototype = prototypeId(Object.getPrototypeOf(value));
  const isList = Array.isArray(value) || ArrayBuffer.isView(value);
  return isList ? prototype : `${prototype} ${Object.keys(value).join()}`;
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
      if (names.has(specifier)) return { url: specifier, shortCircuit: true };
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

/** The files with their operations wrapped, each known by its index in `operations`, where `seen` takes what it shows. */
function observedSources(
  files: Readonly<Record<string, string>>,
  operations: readonly Operation[],
  seen: readonly Seen[],
): ReadonlyMap<string, string> {
  const indexes = new Map(operations.map((operation, index) => [placeOf(operation), index]));
  return new Map(
    Object.entries(files).map(([file, text]) => {
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const wraps = typedOperations(source).flatMap((operation) => {
        const { line, character } = source.getLineAndCharacterOfPosition(operation.node.getStart());
        const index = indexes.get(placeOf({ file, line: line + 1, column: character + 1, end: operation.node.end }));
        if (index === undefined) return [];
        const observed = observedOperation(operation, index, OBSERVE);
        seen[index]!.isComplete = observed.isComplete;
        return observed.wraps;
      });
      return [file, wrappedSource(text, wraps)];
    }),
  );
}

/** Loads the file `entry` of a program, and looks at `operations` while `run` works with its exports. */
export async function observedTypes(
  program: PreparedBenchmarkProgram,
  operations: readonly Operation[],
  entry: string,
  run: (exports: Record<string, unknown>) => void,
): Promise<ObservedTypes> {
  const seen = operations.map((): Seen => ({ runs: 0, types: [], isStable: true, isComplete: false }));
  const observe = (index: number, isFirst: boolean, place: number, aspect: Aspect, ...values: unknown[]): unknown => {
    const operation = seen[index]!;
    if (isFirst) operation.runs++;
    if (operation.isStable) {
      const type = typeOf(values[0], aspect);
      operation.isStable = (operation.types[place] ??= type) === type;
    }
    return values.at(-1);
  };
  Object.assign(globalThis, { [OBSERVE]: observe });
  run(await load(program, entry, observedSources(program.files, operations, seen)));
  const repeated = operations
    .map(({ proof }, index) => ({ proof, ...seen[index]! }))
    .filter(({ proof, runs, isComplete }) => proof === "dynamic" && runs > 1 && isComplete);
  return {
    types: proofCounts(operations),
    runs: proofCounts(operations.map(({ proof }, index) => ({ proof, count: seen[index]!.runs }))),
    repeated: repeated.length,
    guessable: repeated.filter(({ isStable }) => isStable).length,
  };
}
