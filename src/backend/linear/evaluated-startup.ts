// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#6936, #9024) A program's top-level code, run while compiling. A module without imports reads no clock, no input and
// no entropy, so it always starts the same way. The compiler starts it once, and the emitted module begins with the
// objects and globals that are left.
//
// Code that throws, traps or takes too long keeps its place at run time, where its failure belongs.

import { readsThrownValue } from "../../shared/contracts/thrown-value-abi.js";
import { constant } from "../../wasm/model/constants.js";
import type { WasmExport } from "../../wasm/model/module-records.js";
import { withoutFinishedSetups } from "../../wasm/physical/finished-setups.js";
import type { PackedStorage } from "../../wasm/physical/packed-code.js";
import { LiveCode, roomIn, type StartModule, withStepLimit } from "../../wasm/physical/started-module.js";
import { PAGE_SIZE, pagesOf } from "./memory-image.js";

/** What a program that has started needs to go on: the start of its memory, and the globals that changed. */
export interface ProgramState {
  readonly dataSegments: PackedStorage["dataSegments"];
  /** So many bytes of memory it needs. */
  readonly memoryEnd: number;
  readonly globals: ReadonlyMap<number, number | bigint>;
}
/** What the code that is left after the start names. */
export interface LeftCode {
  /** Any of them can be the address of a static object. */
  readonly integers: ReadonlySet<number | bigint>;
  /** Not those that only {@link StartedProgram.rootVisitors} name. */
  readonly globals: ReadonlySet<number>;
}
/** Knows which types the words of the memory and the globals have. */
export interface StartedProgram {
  /** The functions that read all globals to find objects. An object that only they find has no use. */
  readonly rootVisitors: ReadonlySet<number>;
  /** Nothing when the objects take more than `room` bytes. */
  state(
    memory: ArrayBuffer,
    global: (index: number) => number | bigint,
    code: LeftCode,
    room: number,
  ): ProgramState | undefined;
}

const MAX_PAGES = 4096;

/** What the memory and the globals hold when the code of a call can run. */
interface AfterStart {
  readonly memory: ArrayBuffer;
  /** The value of a global that can change. */
  global(index: number): number | bigint;
  /** So many bytes may the start have added. */
  readonly room: number;
}

/** Nothing when the start must stay at run time. */
function afterStart(module: PackedStorage, start: StartModule): AfterStart | undefined {
  if (module.startFuncIdx === undefined) return { ...asWritten(module), room: 0 };
  const started = start(observable(module));
  if (!started) return undefined;
  const { exports, size } = started;
  return {
    memory: (exports[MEMORY] as WebAssembly.Memory).buffer,
    global: (index) => (exports[globalExport(index)] as WebAssembly.Global | undefined)?.value,
    room: roomIn(size),
  };
}

/** A module without a start begins with what is written in it. */
function asWritten({ memories, dataSegments, globals }: PackedStorage): Omit<AfterStart, "room"> {
  const memory = new Uint8Array(memories[0]!.min * PAGE_SIZE);
  for (const { offset, bytes } of dataSegments) memory.set(bytes, offset);
  return { memory: memory.buffer, global: (index) => (globals[index]!.init[0] as { value: number | bigint }).value };
}

/**
 * `module` with its start already done, and without the code and the objects that nothing can reach then. It is `module`
 * itself when the start must stay at run time.
 */
export function evaluateStartup<M extends PackedStorage>(module: M, program: StartedProgram, start: StartModule): M {
  const started = afterStart(module, start);
  if (!started) return module;
  const { left, named } = withoutUnreachableCode(withoutFinishedSetups(module, started.global), program.rootVisitors);
  const state = program.state(started.memory, started.global, named, started.room);
  if (!state) return module;
  return {
    ...left,
    startFuncIdx: undefined,
    memories: module.memories.map((memory) => ({ ...memory, min: pagesOf(state.memoryEnd) })),
    dataSegments: state.dataSegments,
    globals: module.globals.map((global, index) => {
      const value = state.globals.get(index);
      return value === undefined ? global : { ...global, init: [constant({ type: global.type, value })] };
    }),
  };
}

/** What is `left` of `module`, and what is `named` in that code. */
function withoutUnreachableCode<M extends PackedStorage>(
  module: M,
  rootVisitors: ReadonlySet<number>,
): { left: M; named: LeftCode } {
  const integers = new Set<number | bigint>();
  const globals = new Set<number>();
  const live = new LiveCode(module, {
    integer: (value) => void integers.add(value),
    global: (index, by) => {
      if (by === undefined || !rootVisitors.has(by)) globals.add(index);
    },
  });
  const publish = (exports: readonly WasmExport[]): void => {
    for (const { desc } of exports) {
      if (desc.kind === "func") live.reach(desc.index);
      if (desc.kind !== "global") continue;
      globals.add(desc.index);
      // Code holds the value of a constant global itself, so only a host reads the global.
      live.look(module.code.pack(module.globals[desc.index]!.init));
    }
    while (live.next());
  };
  const exports = module.exports.filter(({ name }) => !readsThrownValue(name));
  publish(exports);
  if (live.throws) publish(module.exports);
  const left = { ...module, exports: live.throws ? module.exports : exports, functions: live.withoutOthers() };
  return { left, named: { integers, globals } };
}

const MEMORY = "memory";
const globalExport = (index: number): string => `global ${index}`;

/** `module` with its state exported, and with limits on what its start may take. */
function observable(module: PackedStorage): PackedStorage {
  const globals = module.globals.flatMap(({ mutable }, index): WasmExport[] =>
    mutable ? [{ name: globalExport(index), desc: { kind: "global", index } }] : [],
  );
  const memories = module.memories.map(({ min }) => ({ min, max: Math.max(min, MAX_PAGES) }));
  const memory: WasmExport = { name: MEMORY, desc: { kind: "memory", index: 0 } };
  return withStepLimit({ ...module, memories, exports: [memory, ...globals] });
}
