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
import { LiveCode, type ModuleStart, type StartLimits, withStepLimit } from "../../wasm/physical/started-module.js";
import { PAGE_SIZE, pagesOf } from "./memory-image.js";
import { finishesOutput, finishedOutput, type MachineState, withFinalLength } from "./settled-output.js";

/** What a program that has started needs to go on: the start of its memory, and the globals that changed. */
export interface ProgramState {
  /** The memory from its first address, and what of it is not zero. */
  readonly image: Uint8Array;
  readonly dataSegments: PackedStorage["dataSegments"];
  /** So many bytes of memory it needs. */
  readonly memoryEnd: number;
  readonly globals: ReadonlyMap<number, number | bigint>;
}
/** What the code that is left after the start names. */
export interface LeftCode {
  /** Any of them can be the address of a static object. */
  readonly integers: ReadonlySet<number | bigint>;
  /** Neither these nor those it writes include what only {@link StartedProgram.rootVisitors} name. */
  readonly globals: ReadonlySet<number>;
  readonly written: ReadonlySet<number>;
}
type RootVisitors = Pick<ReadonlySet<number>, "has">;
/** Knows which types the words of the memory and the globals have. */
export interface StartedProgram {
  /** The functions that read the globals to find objects. An object that only they find has no use. */
  readonly rootVisitors: RootVisitors;
  /** Nothing when the objects take more than `room` bytes. */
  state(
    memory: ArrayBuffer,
    global: (index: number) => number | bigint,
    code: LeftCode,
    room: number,
  ): ProgramState | undefined;
}

/** A module that begins behind its start, and with what. */
export interface Evaluated<M extends PackedStorage = PackedStorage> {
  readonly module: M;
  readonly state: ProgramState;
  /** The globals that may still change. */
  readonly written: ReadonlySet<number>;
}

const MAX_PAGES = 4096;

/** What the memory and the globals hold when the code of a call can run. */
interface AfterStart extends MachineState {
  /** So many bytes may the start have added. */
  readonly room: number;
  /** Finishes the text that the program printed, if that is all that is left to do. */
  readonly finish?: () => number;
}

/** Nothing when the start must stay at run time. */
function afterStart(module: PackedStorage, start: ModuleStart, finish: number | undefined): AfterStart | undefined {
  if (module.startFuncIdx === undefined) return { ...asWritten(module), room: 0 };
  const started = start.run(observable(module, finish, start));
  if (!started) return undefined;
  const { exports, size } = started;
  return {
    get memory() {
      return (exports[MEMORY] as WebAssembly.Memory).buffer;
    },
    global: (index) => (exports[globalExport(index)] as WebAssembly.Global | undefined)?.value,
    room: start.room(size),
    finish: exports[FINISH] as (() => number) | undefined,
  };
}

/** A module without a start begins with what is written in it. */
function asWritten({ memories, dataSegments, globals }: PackedStorage): Omit<AfterStart, "room"> {
  const memory = new Uint8Array(memories[0]!.min * PAGE_SIZE);
  for (const { offset, bytes } of dataSegments) memory.set(bytes, offset);
  return { memory: memory.buffer, global: (index) => (globals[index]!.init[0] as { value: number | bigint }).value };
}

/**
 * `module` with its start already done, and without the code and the objects that nothing can reach then. The start stays
 * at run time when it must. `improve` writes the code anew for what it finds in the evaluated module, or without that.
 */
export function evaluateStartup<M extends PackedStorage>(
  module: M,
  program: StartedProgram,
  start: ModuleStart,
  improve: (evaluated?: Evaluated) => M,
): M {
  const finish = start.entered ? undefined : finishesOutput(module);
  const started = afterStart(start.entered?.(module) ?? module, start, finish);
  if (!started) return improve();
  const { room } = started;
  const evaluated = beginningAt(started, module, program, room);
  if (!evaluated) return improve();
  if (finish !== undefined && started.finish) {
    const output = finishedOutput(started.finish, changingGlobals(module), started);
    const finished = output && beginningAt(output, withFinalLength(module, finish, output.length), program, room);
    // Such a program has nothing left to do that better code could speed up.
    if (finished && dataSize(finished.module) <= dataSize(evaluated.module) + FINISHING_CODE) return finished.module;
  }
  // Better code names nothing that the module it is for does not have.
  const { left } = withoutUnreachableCode(improve(evaluated), program.rootVisitors);
  return beginningWith(left, evaluated.state);
}
/** The code that finishes a text takes so many bytes. In one piece, a text with parts that repeat can take more. */
const FINISHING_CODE = 4096;
const dataSize = ({ dataSegments }: PackedStorage): number =>
  dataSegments.reduce((sum, { bytes }) => sum + bytes.length, 0);

/** `module` begins with this state in place of its start. Nothing when its objects take more than `room` bytes. */
function beginningAt<M extends PackedStorage>(
  { memory, global }: MachineState,
  module: M,
  program: StartedProgram,
  room: number,
): Evaluated<M> | undefined {
  const { left, named } = withoutUnreachableCode(withoutFinishedSetups(module, global), program.rootVisitors);
  const state = program.state(memory, global, named, room);
  return state && { module: beginningWith(left, state), state, written: named.written };
}
function beginningWith<M extends PackedStorage>(module: M, state: ProgramState): M {
  return {
    ...module,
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
  rootVisitors: RootVisitors,
): { left: M; named: LeftCode } {
  const integers = new Set<number | bigint>();
  const globals = new Set<number>();
  const written = new Set<number>();
  const live = new LiveCode(module, {
    integer: (value) => void integers.add(value),
    global: (index, by, isWritten) => {
      if (by !== undefined && rootVisitors.has(by)) return;
      globals.add(index);
      if (isWritten) written.add(index);
    },
  });
  const publish = (exports: readonly WasmExport[]): void => {
    for (const { desc } of exports) {
      if (desc.kind === "func") live.reach(desc.index);
      if (desc.kind !== "global") continue;
      globals.add(desc.index);
      // By the host.
      written.add(desc.index);
      // Code holds the value of a constant global itself, so only a host reads the global.
      live.look(module.code.pack(module.globals[desc.index]!.init));
    }
    while (live.next());
  };
  const exports = module.exports.filter(({ name }) => !readsThrownValue(name));
  publish(exports);
  if (live.throws) publish(module.exports);
  const left = { ...module, exports: live.throws ? module.exports : exports, functions: live.withoutOthers() };
  return { left, named: { integers, globals, written } };
}

const MEMORY = "memory";
const FINISH = "finish";
const changingGlobals = ({ globals }: PackedStorage): readonly number[] =>
  globals.flatMap(({ mutable }, index) => (mutable ? [index] : []));
const globalExport = (index: number): string => `global ${index}`;

/** `module` with its state and the function `finish` exported, and with limits on what its start may take. */
function observable(module: PackedStorage, finish: number | undefined, limits: StartLimits): PackedStorage {
  const globals = changingGlobals(module).map(
    (index): WasmExport => ({ name: globalExport(index), desc: { kind: "global", index } }),
  );
  const functions: WasmExport[] = finish === undefined ? [] : [{ name: FINISH, desc: { kind: "func", index: finish } }];
  const memories = module.memories.map(({ min }) => ({ min, max: Math.max(min, MAX_PAGES) }));
  const memory: WasmExport = { name: MEMORY, desc: { kind: "memory", index: 0 } };
  return withStepLimit({ ...module, memories, exports: [memory, ...globals, ...functions] }, limits);
}
