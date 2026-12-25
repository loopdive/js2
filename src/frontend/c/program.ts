// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A C program with its library as the typed IR program that the shared preparation, optimizer and backends take. */
import { AllocSiteRegistry } from "../../ir/analysis/alloc-registry.js";
import { createIrSourceId } from "../../shared/contracts/identity-values.js";
import { type ProgramInput, programInput, sourceUnitId } from "../program-input.js";
import { HEADERS } from "./library/headers.js";
import { LIBRARY } from "./library/library.js";
import { CModule, type HostStub } from "./module.js";
import { parseC } from "./parser.js";
import { type CSource, type FindInclude, preprocess } from "./preprocessor.js";
import type { DataSegment } from "./static-data.js";
import type { TranslationUnit } from "./syntax.js";

export interface CProgramOptions {
  /** Reads the files that the program includes with `#include "name"`. */
  readonly include?: FindInclude;
  /** The macros that are defined from the start, as with the option `-D` of a C compiler. */
  readonly defines?: Readonly<Record<string, string>>;
}

export interface CProgram {
  readonly input: ProgramInput;
  readonly hosts: readonly HostStub[];
  /** What the memory holds at the start. */
  readonly segments: readonly DataSegment[];
  /** How many bytes the stack and the variables take. */
  readonly memorySize: number;
}

const START = "<start>";

/** The syntax of the program and of the library behind it. */
export function cUnits(source: CSource, { include, defines = {} }: CProgramOptions = {}): readonly TranslationUnit[] {
  const find: FindInclude = (name, from) => {
    const own = from === undefined ? undefined : include?.(name, from);
    const text = HEADERS.get(name);
    return own ?? (text === undefined ? undefined : { name: `<${name}>`, text });
  };
  const unitOf = (file: CSource) => parseC(preprocess(file, find, defines), file.name);
  return [unitOf(source), unitOf({ name: "<library>", text: LIBRARY })];
}

export function cProgram(source: CSource, options?: CProgramOptions): CProgram {
  const { name: fileName } = source;
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: fileName });
  const allocations = new AllocSiteRegistry();
  const module = new CModule(cUnits(source, options), {
    sourceId,
    start: { unitId: sourceUnitId(sourceId, "module-init", 0), name: START },
    allocations,
    unitId: (ordinal) => sourceUnitId(sourceId, "top-level-function", ordinal),
  });
  const start = module.translate({ position: { file: fileName, line: 1, column: 1 } });
  const { functions, globals, hosts, segments, data } = module;
  return {
    input: programInput({ sourceId, fileName, start, functions, globals, allocations }),
    hosts,
    segments,
    memorySize: data.size,
  };
}
