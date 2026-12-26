// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import type { LocatePlace } from "../ir/control-flow/unsupported-throws.js";
import { irUnitCallableBindingId } from "../ir/callable-bindings.js";
import { emittedProgramBindingIndex } from "../ir/prepared-program/program-consumer.js";
import type { EmittedPreparedIrProgram } from "../ir/prepared-program/program.js";
import { performanceReport, type PerformanceReport, type WasmFunction } from "../ir/text/performance-report.js";
import { type SourceFunction, sourceFunctions } from "../ir/text/slow-spots.js";
import type { AnnotatedProgram } from "../ir/text/source-units.js";
import { isNodeLibraryFile } from "../shared/contracts/node-library-files.js";
import { emittedFunctionBodies } from "../wasm/code-immediates.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";

/** (#9476) What the report needs of the final IR, without the bodies, which the compile then can release. */
export function reportedFunctions(
  program: AnnotatedProgram,
  sources: Iterable<readonly [file: string, text: string]>,
): readonly SourceFunction[] {
  return sourceFunctions(
    program,
    new Map([...sources].filter(([name]) => !isNodeLibraryFile(normalizeMultiFileName(name)))),
  );
}

/** (#9476) The report for the files the caller supplied, at the places that `located` gives. */
export function programPerformanceReport(
  reported: readonly SourceFunction[],
  files: Readonly<Record<string, string>>,
  located: LocatePlace | undefined,
  { emission, binary }: { readonly emission: EmittedPreparedIrProgram; readonly binary: Uint8Array },
): PerformanceReport {
  const supplied = new Set(Object.keys(files).map(normalizeMultiFileName));
  const functions = reported.flatMap((fn) => {
    if (!supplied.has(normalizeMultiFileName(fn.file))) return [];
    const placeOf = (place: Pick<SourceFunction, "line" | "column">) => {
      const at = { file: fn.file, line: place.line, column: place.column };
      return located ? located(at) : at;
    };
    const { file, line = 1 } = placeOf(fn);
    // The program's JavaScript form names the function that only `export default` names.
    const name = fn.name === `${VALUE_BRIDGE_PREFIX}default` ? "the default export" : fn.name;
    if (file === undefined || name.startsWith(VALUE_BRIDGE_PREFIX)) return [];
    const spots = fn.spots.map((spot) => ({
      ...spot,
      line: placeOf(spot).line ?? line,
    }));
    return [{ ...fn, name, file, line, spots }];
  });
  return performanceReport(functions, codeFinder(emission, binary));
}

function codeFinder(emission: EmittedPreparedIrProgram, binary: Uint8Array) {
  const imported = emission.module.imports.filter(({ desc }) => desc.kind === "func").length;
  const offsets = Array.from(emittedFunctionBodies(binary), ({ byteOffset }) => byteOffset - binary.byteOffset);
  return ({ unitId, name }: SourceFunction["parts"][number]): WasmFunction | undefined => {
    const slot = emittedProgramBindingIndex(emission, irUnitCallableBindingId(unitId));
    return slot?.space === "function" ? { name, offset: offsets[slot.index - imported]! } : undefined;
  };
}
