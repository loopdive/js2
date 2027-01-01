// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A C program with its library as the typed IR program that the shared preparation, optimizer and backends take. */
import type { HostStub } from "@loopdive/js2-core/shared/contracts/host-stub.js";
import { type DataSegment, wholeProgramHome } from "@loopdive/js2-core/frontend/addressed-module.js";
import type { ProgramInput } from "@loopdive/js2-core/frontend/program-input.js";
import { HEADERS } from "./library/headers.js";
import { LIBRARY } from "./library/library.js";
import { CModule } from "./module.js";
import { parseC } from "./parser.js";
import { type CSource, type FindInclude, preprocess } from "./preprocessor.js";
import type { TranslationUnit } from "./syntax.js";

export interface CProgramOptions {
  /** Reads the files that the program includes with `#include "name"`. */
  readonly include?: FindInclude;
  /** Extra C files, each with a separate preprocessor and file scope. */
  readonly units?: readonly CSource[];
  /** A reactor exports these entry points and initializes without main. */
  readonly exports?: readonly string[];
  /** The macros that are defined from the start, as with the option `-D` of a C compiler. */
  readonly defines?: Readonly<Record<string, string>>;
}

export interface CProgram {
  readonly input: ProgramInput;
  readonly exports?: readonly string[];
  readonly hosts: readonly HostStub[];
  /** What the memory holds at the start. */
  readonly segments: readonly DataSegment[];
  /** How many bytes the stack and the variables take. */
  readonly memorySize: number;
}

/** The syntax of the program's files and of the library behind them. */
export function cUnits(
  sources: readonly CSource[],
  { include, defines = {} }: CProgramOptions = {},
): readonly TranslationUnit[] {
  const find: FindInclude = (name, from) => {
    const own = from === undefined ? undefined : include?.(name, from);
    const text = HEADERS.get(name);
    return own ?? (text === undefined ? undefined : { name: `<${name}>`, text });
  };
  const unitOf = (file: CSource) => parseC(preprocess(file, find, defines), file.name);
  return [...sources, { name: "<library>", text: LIBRARY }].map(unitOf);
}

export function cProgram(source: CSource, options?: CProgramOptions): CProgram {
  const { name: fileName } = source;
  const module = new CModule(cUnits([source, ...(options?.units ?? [])], options), wholeProgramHome(fileName));
  const input = module.translate(fileName, { position: { file: fileName, line: 1, column: 1 } }, options?.exports);
  const { hosts, segments, data } = module;
  return { input, exports: options?.exports, hosts, segments, memorySize: data.size };
}
