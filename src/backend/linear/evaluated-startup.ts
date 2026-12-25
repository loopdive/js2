// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#6936, #9024) A program's top-level code, run while compiling. A module without imports reads no clock, no input and
// no entropy, so it always starts the same way. The compiler starts it once, and the emitted module begins with the
// objects and globals that are left.
//
// Code that throws, traps or takes too long keeps its place at run time, where its failure belongs.

import { FIRST_ADDRESS } from "../../shared/contracts/linear-memory-layout.js";
import { readsThrownValue } from "../../shared/contracts/thrown-value-abi.js";
import { constant } from "../../wasm/model/constants.js";
import type { WasmExport } from "../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { LiveCode, roomIn, type StartModule, withStepLimit } from "../../wasm/physical/started-module.js";
import { nonZeroSegments, pagesOf } from "./memory-image.js";

/** What a program that has started needs to go on: the start of its memory, and the globals that changed. */
export interface ProgramState {
  readonly image: Uint8Array;
  readonly globals: ReadonlyMap<number, number | bigint>;
}
/** Knows which types the words of the memory and the globals have. */
export interface StartedProgram {
  /** Nothing when the objects take more than `room` bytes. */
  state(memory: ArrayBuffer, global: (index: number) => number | bigint, room: number): ProgramState | undefined;
}

const MAX_PAGES = 4096;

/** The state of a program behind its top-level code. */
export interface Started {
  readonly state: ProgramState;
  /** An i32 as a number. */
  readonly globalValue: (index: number) => unknown;
}

/** Runs the start of `module`. Nothing when it has none or it must stay at run time. */
export function runStart(
  module: PhysicalModuleStorage,
  program: StartedProgram,
  start: StartModule,
): Started | undefined {
  if (module.startFuncIdx === undefined) return undefined;
  const started = start(observable(module));
  if (!started) return undefined;
  const { exports, size } = started;
  const globalValue = (index: number) => (exports[globalExport(index)] as WebAssembly.Global | undefined)?.value;
  const state = program.state((exports[MEMORY] as WebAssembly.Memory).buffer, globalValue, roomIn(size));
  return state && { state, globalValue };
}

/** `module`, which has no start any more, with the memory and the globals of `state`. */
export function beginningWith<M extends PhysicalModuleStorage>(module: M, { image, globals }: ProgramState): M {
  return withoutUnreachableCode({
    ...module,
    memories: [{ min: pagesOf(image.length) }],
    dataSegments: nonZeroSegments(image, FIRST_ADDRESS),
    globals: module.globals.map((global, index) => {
      const value = globals.get(index);
      return value === undefined ? global : { ...global, init: [constant({ type: global.type, value })] };
    }),
  });
}

function withoutUnreachableCode<M extends PhysicalModuleStorage>(module: M): M {
  const live = new LiveCode(module);
  const publish = (exports: readonly WasmExport[]): void => {
    for (const { desc } of exports) if (desc.kind === "func") live.reach(desc.index);
    while (live.next());
  };
  const exports = module.exports.filter(({ name }) => !readsThrownValue(name));
  for (const { init } of module.globals) live.look(init);
  publish(exports);
  if (live.throws) publish(module.exports);
  return { ...module, exports: live.throws ? module.exports : exports, functions: live.withoutOthers() };
}

const MEMORY = "memory";
const globalExport = (index: number): string => `global ${index}`;

/** `module` with its state exported, and with limits on what its start may take. */
function observable(module: PhysicalModuleStorage): PhysicalModuleStorage {
  const globals = module.globals.flatMap(({ mutable }, index): WasmExport[] =>
    mutable ? [{ name: globalExport(index), desc: { kind: "global", index } }] : [],
  );
  const memories = module.memories.map(({ min }) => ({ min, max: Math.max(min, MAX_PAGES) }));
  const memory: WasmExport = { name: MEMORY, desc: { kind: "memory", index: 0 } };
  return withStepLimit({ ...module, memories, exports: [memory, ...globals] });
}
