// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#6936, #9024) A program's top-level code, run while compiling. A module without imports reads no clock, no input and
// no entropy, so it always starts the same way. The compiler starts it once, and the emitted module begins with the
// objects and globals that are left.
//
// Code that throws, traps or takes too long keeps its place at run time, where its failure belongs.

import { FIRST_ADDRESS } from "../../shared/contracts/linear-memory-layout.js";
import type { Instr } from "../../wasm/model/instructions.js";
import { rewriteChildren, walkChildren, walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { WasmExport, WasmFunction } from "../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { call, get, I32, i32, op, trapIf } from "./emit.js";
import { nonZeroSegments, pagesOf } from "./memory-image.js";
import { constant } from "./static-image.js";

/** Instantiates a module: its exports and its size in bytes, or nothing when it does not start. */
export type StartModule = (
  module: PhysicalModuleStorage,
) => { readonly exports: WebAssembly.Exports; readonly size: number } | undefined;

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

/** Instructions a start may take, where 64 copied bytes count as one: about a second, at most a few. */
const MAX_STEPS = 400_000_000;
const MAX_PAGES = 4096;
/** So much may the objects add to the module: a third of its size, within these bounds. */
const ROOM = { least: 1 << 16, most: 1 << 20 };

/** `module` with its start already done, or `module` itself when it has none or it must stay at run time. */
export function evaluateStartup<M extends PhysicalModuleStorage>(
  module: M,
  program: StartedProgram,
  start: StartModule,
): M {
  if (module.startFuncIdx === undefined) return module;
  const started = start(observable(module));
  if (!started) return module;
  const { exports, size } = started;
  const state = program.state(
    (exports[MEMORY] as WebAssembly.Memory).buffer,
    (index) => (exports[globalExport(index)] as WebAssembly.Global).value,
    Math.min(ROOM.most, Math.max(ROOM.least, size / 3)),
  );
  if (!state) return module;
  return withoutUnreachableCode({
    ...module,
    startFuncIdx: undefined,
    memories: [{ min: pagesOf(state.image.length) }],
    dataSegments: nonZeroSegments(state.image, FIRST_ADDRESS),
    globals: module.globals.map((global, index) => {
      const value = state.globals.get(index);
      return value === undefined ? global : { ...global, init: [constant({ type: global.type, value })] };
    }),
  });
}

/** `rewriteChildren` nests the same way in both languages. */
type Rewrite = Parameters<typeof rewriteChildren>[1];
const MEMORY = "memory";
const globalExport = (index: number): string => `global ${index}`;

/** `module` with its state exported, and with a limit on the steps it takes. */
function observable(module: PhysicalModuleStorage): PhysicalModuleStorage {
  const left = module.globals.length;
  const spend = (steps: Instr[]): Instr[] => [
    { op: "global.get", index: left },
    ...steps,
    op("i32.sub"),
    { op: "global.set", index: left },
    { op: "global.get", index: left },
    i32(0),
    op("i32.lt_s"),
    trapIf(),
  ];
  /** Pays for one run of `body` in advance. A loop in it pays for its own passes. */
  const step = (body: readonly Instr[]): Instr[] => spend([i32(1 + ownInstructions(body))]);
  const bulk = ["memory.copy", "memory.fill"] as const;
  const counted = (body: readonly Instr[]): Instr[] =>
    body.map((instr) => {
      const bulkIndex = bulk.findIndex((name) => name === instr.op);
      if (bulkIndex >= 0) return call(module.functions.length + bulkIndex);
      const inner = rewriteChildren(instr as NeutralInstr, counted as Rewrite) as Instr;
      return inner.op === "loop" && instr.op === "loop"
        ? { ...inner, body: [...step(instr.body), ...inner.body] }
        : inner;
    });
  const [target, source, bytes] = [0, 1, 2];
  const bulkFunctions = bulk.map(
    (name): WasmFunction => ({
      name,
      typeIdx: module.types.length,
      locals: [],
      body: [...spend([get(bytes), i32(6), op("i32.shr_u")]), get(target), get(source), get(bytes), op(name)],
      exported: false,
    }),
  );
  const exports: WasmExport[] = module.globals.flatMap(({ mutable }, index) =>
    mutable ? [{ name: globalExport(index), desc: { kind: "global", index } }] : [],
  );
  return {
    ...module,
    types: [...module.types, { kind: "func", params: [I32, I32, I32], results: [] }],
    functions: [
      ...module.functions.map((fn) => ({ ...fn, body: [...step(fn.body), ...counted(fn.body)] })),
      ...bulkFunctions,
    ],
    globals: [...module.globals, { name: "steps", type: I32, mutable: true, init: [i32(MAX_STEPS)] }],
    memories: module.memories.map(({ min }) => ({ min, max: Math.max(min, MAX_PAGES) })),
    exports: [{ name: MEMORY, desc: { kind: "memory", index: 0 } }, ...exports],
  };
}

/** How many instructions a body has outside of its loops. */
function ownInstructions(body: readonly Instr[]): number {
  let count = body.length;
  for (const instr of body)
    if (instr.op !== "loop") walkChildren(instr, (children) => void (count += ownInstructions(children)));
  return count;
}

/** A function that only the start needed keeps its index, but not its code. */
function withoutUnreachableCode<M extends PhysicalModuleStorage>(module: M): M {
  const reached = new Set<number>();
  const pending: number[] = [];
  const reach = (index: number): void => {
    if (reached.has(index)) return;
    reached.add(index);
    pending.push(index);
  };
  for (const { desc } of module.exports) if (desc.kind === "func") reach(desc.index);
  for (const { funcIndices } of module.elements) funcIndices.forEach(reach);
  for (let index = pending.pop(); index !== undefined; index = pending.pop())
    walkInstructionDag(module.functions[index]!.body, (instr) => {
      if (instr.op === "call" || instr.op === "return_call") reach(instr.funcIdx);
    });
  const functions = module.functions.map((fn, index) =>
    reached.has(index) ? fn : { ...fn, locals: [], body: [op("unreachable")] },
  );
  return { ...module, functions };
}
