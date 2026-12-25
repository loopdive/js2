// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Rust program as the typed IR program that the shared preparation, optimizer and backends take. */
import type { DataSegment, HostStub } from "../addressed-module.js";
import type { ProgramInput } from "../program-input.js";
import type { RustProgram } from "./mir.js";
import { RustModule } from "./module.js";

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
  const module = new RustModule(program, fileName);
  const input = module.translate();
  const { hosts, image } = module;
  const exports = program.exports.map(({ name }) => name);
  return { input, hosts, exports, segments: image.segments, memorySize: image.size };
}
