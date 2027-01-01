// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Rust program as the typed IR program that the shared preparation, optimizer and backends take. */
import type { HostStub } from "@loopdive/js2-core/shared/contracts/host-stub.js";
import { type DataSegment, wholeProgramHome } from "@loopdive/js2-core/frontend/addressed-module.js";
import type { ProgramInput } from "@loopdive/js2-core/frontend/program-input.js";
import { refuse } from "./diagnostics.js";
import type { RustProgram } from "./mir.js";
import { RustModule } from "./module.js";

/** What every module exports by itself. */
const OWN_EXPORTS = new Set(["memory", "_start"]);

export interface RustProgramInput {
  readonly input: ProgramInput;
  readonly hosts: readonly HostStub[];
  /** The names of the functions that the program exports. */
  readonly exports: readonly string[];
  /** What the memory holds at the start. */
  readonly segments: readonly DataSegment[];
  /** How many bytes the stack and the data take. */
  readonly memorySize: number;
}

export function rustProgram(program: RustProgram, fileName: string): RustProgramInput {
  const exports = program.exports.map(({ name }) => name);
  const taken = exports.find((name) => OWN_EXPORTS.has(name));
  if (taken) refuse("an exported function with this name", taken);
  const module = new RustModule(program, wholeProgramHome(fileName));
  const input = module.translate(fileName);
  const { hosts, image } = module;
  return { input, hosts, exports, segments: image.segments, memorySize: image.size };
}
