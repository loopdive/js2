// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The order startup runs a program's sources in, for the Prepared whole-program path. */
import { moduleTypeOf } from "../../shared/contracts/typed-module.js";
import { evaluationOrder } from "../../shared/evaluation-order.js";
import { ts } from "../../ts-api.js";

/**
 * (#9725) Whether `source` is a bytes module. Its value is made when the program loads (CreateBytesModule), of the
 * intrinsics, and nothing else of its evaluation shows: startup runs it first, before any code can replace those.
 */
export const isMadeAtLoad = (source: ts.SourceFile): boolean => moduleTypeOf(source.fileName) === "bytes";

/**
 * The {@link evaluationOrder} of a program's `sources` from its entry, after those made at load. The sources that no request reaches follow in the
 * order of `sources`. A Script entry requests nothing, so it keeps its own place there.
 */
export function moduleEvaluationOrder<T extends { readonly sourceFile: ts.SourceFile; readonly kind: string }>(
  sources: readonly T[],
  requested: (source: T) => readonly T[],
): T[] {
  const entry = sources.find(({ kind }) => kind === "entry");
  const first = entry && ts.isExternalModule(entry.sourceFile) ? [entry] : [];
  const atLoad = sources.filter(({ sourceFile }) => isMadeAtLoad(sourceFile));
  return evaluationOrder([...atLoad, ...first, ...sources], requested);
}
