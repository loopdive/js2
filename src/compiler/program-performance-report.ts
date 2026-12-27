// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import type { LocatePlace } from "../ir/control-flow/unsupported-throws.js";
import { irUnitCallableBindingId } from "../ir/callable-bindings.js";
import { emittedProgramBindingIndex } from "../ir/prepared-program/program-consumer.js";
import type { EmittedPreparedIrProgram } from "../ir/prepared-program/program.js";
import { type ProvenOperation, provenOperations } from "../ir/text/type-proofs.js";
import { performanceReport, type PerformanceReport, type WasmFunction } from "../ir/text/performance-report.js";
import { type SourceFunction, sourceFunctions } from "../ir/text/slow-spots.js";
import type { AnnotatedProgram } from "../ir/text/source-units.js";
import { isNodeLibraryFile } from "../shared/contracts/node-library-files.js";
import { operationKeys } from "./typed-operations.js";
import { emittedFunctionBodies } from "../wasm/code-immediates.js";
import type { ts } from "../ts-api.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";

/** (#9476) What the report needs of the final IR, without the bodies, which the compile then can release. */
export interface ReportedProgram {
  readonly functions: readonly SourceFunction[];
  readonly operations: readonly ProvenOperation[];
}

export function reportedProgram(program: AnnotatedProgram, sources: readonly ts.SourceFile[]): ReportedProgram {
  const own = sources.filter(({ fileName }) => !isNodeLibraryFile(normalizeMultiFileName(fileName)));
  const keys = new Map(own.map((source) => [source.fileName, operationKeys(source)]));
  const units = new Set(program.inventory.allUnits.map(({ id }) => id));
  return {
    functions: sourceFunctions(program, new Map(own.map(({ fileName, text }) => [fileName, text]))),
    operations: provenOperations(
      program.ir.functions,
      (file, key) => keys.get(file)?.has(key) === true,
      (unit) => units.has(unit),
    ),
  };
}

export interface ProgramSpeed {
  readonly performanceReport: PerformanceReport;
  /** (#9513) What `performanceReport.types` counts, one by one. */
  readonly typedOperations: readonly ProvenOperation[];
}

/**
 * (#9476) The report for the files the caller supplied, at the places that `located` gives. Without `binary`, it does not say
 * where the code is: a program on a compiled library has its functions at other indices.
 */
export function programSpeed(
  { functions, operations }: ReportedProgram,
  files: Readonly<Record<string, string>>,
  located: LocatePlace | undefined,
  { emission, binary }: { readonly emission: EmittedPreparedIrProgram; readonly binary: Uint8Array | undefined },
): ProgramSpeed {
  const supplied = new Set(Object.keys(files).map(normalizeMultiFileName));
  /** `row` at its place in what the caller wrote; undefined for code that the compiler added. */
  const written = <T extends Pick<ProvenOperation, "file" | "line" | "column">>(row: T): T | undefined => {
    if (!supplied.has(normalizeMultiFileName(row.file))) return undefined;
    if (!located) return row;
    const { file, line = 1 } = located({ file: row.file, line: row.line, column: row.column });
    return file === undefined ? undefined : { ...row, file, line };
  };
  const reported = functions.flatMap((fn) => {
    const at = written(fn);
    // The program's JavaScript form names the function that only `export default` names.
    const name = fn.name === `${VALUE_BRIDGE_PREFIX}default` ? "the default export" : fn.name;
    if (!at || name.startsWith(VALUE_BRIDGE_PREFIX)) return [];
    const spots = fn.spots.map((spot) => ({
      ...spot,
      line: written({ file: fn.file, line: spot.line, column: spot.column })?.line ?? at.line,
    }));
    return [{ ...at, name, spots }];
  });
  const typedOperations = operations.flatMap((operation) => written(operation) ?? []);
  return {
    performanceReport: performanceReport(
      reported,
      typedOperations,
      binary ? codeFinder(emission, binary) : () => undefined,
    ),
    typedOperations,
  };
}

function codeFinder(emission: EmittedPreparedIrProgram, binary: Uint8Array) {
  const imported = emission.module.imports.filter(({ desc }) => desc.kind === "func").length;
  const offsets = Array.from(emittedFunctionBodies(binary), ({ byteOffset }) => byteOffset - binary.byteOffset);
  return ({ unitId, name }: SourceFunction["parts"][number]): WasmFunction | undefined => {
    const slot = emittedProgramBindingIndex(emission, irUnitCallableBindingId(unitId));
    return slot?.space === "function" ? { name, offset: offsets[slot.index - imported]! } : undefined;
  };
}
