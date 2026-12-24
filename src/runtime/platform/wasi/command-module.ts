// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8920) A compiled program as a WASI command. The program itself is the same in every environment and closed: it
 * keeps what it prints, exports its start-up and answers what time it is by itself. This turns the finished module,
 * whose objects are lowered already, into one a WASI host runs: `_start` in place of the start-up export, the host's
 * clock and entropy in place of the program's own, and printed text handed over when the program waits and when `_start`
 * or an exported function ends, also by an exception. What a trap or an endless loop leaves behind is not handed over.
 */
import {
  commitDefinedFuncOrdinal,
  inLiveShiftRange,
  mintDefinedFunc,
} from "../../../wasm/physical/function-handles.js";
import { buildStandardTryTable } from "../../../wasm/physical/exception-control.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmExport, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { MATH_RANDOM_STATE } from "../../../wasm/physical/math-random.js";
import { AGENT_WAIT, CLOCK_NOW } from "../../../shared/contracts/host-time.js";
import { HOST_AREA } from "./host-area.js";
import { agentWaitBody, clockNowBody } from "./host-time.js";
import { flushBody, writeBytesBody } from "./stdout-flush.js";

const WASI = "wasi_snapshot_preview1";
/** What a closed program exports for whoever runs it: its start-up, and the text it keeps. */
const START_UP = "__module_init";
const PREPARE = "__stdout_prepare";
const CHAR = "__stdout_char";
const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };

export function toWasiCommand<M extends PhysicalModuleStorage>(program: M): M {
  const { types, imports, functions, globals, memories, funcOrdinalToPosition } = program;
  const module = {
    ...program,
    types: [...types],
    imports: [...imports],
    functions: [...functions],
    globals: [...globals],
    memories: memories.length ? memories : [{ min: 1 }],
    funcOrdinalToPosition: [...funcOrdinalToPosition],
  };
  new CommandModule(module).build();
  return module;
}

class CommandModule {
  readonly #module: PhysicalModuleStorage;

  constructor(module: PhysicalModuleStorage) {
    if (module.imports.length || module.startFuncIdx !== undefined)
      throw new Error("wasi command: the program must be closed and export its start-up");
    this.#module = module;
  }

  build(): void {
    const module = this.#module;
    const flush = this.#exported(PREPARE) && this.#flush();
    this.#connectClock(flush);
    const seed = this.#seedRandom();
    const startUp = this.#exported(START_UP)?.desc.index;
    const run: Instr[] = startUp === undefined ? [] : [{ op: "call", funcIdx: startUp }];
    const start = this.#define("_start", { params: [], results: [] }, { locals: [], body: [...seed, ...run] });
    const own = module.exports.filter(({ name }) => ![START_UP, PREPARE, CHAR].includes(name));
    module.exports = [
      { name: "memory", desc: { kind: "memory", index: 0 } },
      ...[...own, { name: "_start", desc: { kind: "func" as const, index: start } }].map((entry) =>
        flush === undefined || entry.desc.kind !== "func" ? entry : this.#flushing(entry, flush),
      ),
    ];
  }

  #exported(name: string): WasmExport | undefined {
    return this.#module.exports.find((entry) => entry.name === name && entry.desc.kind === "func");
  }

  /** Gives the program's functions that ask for the time the host's answers. */
  #connectClock(flush: FuncHandle | undefined): void {
    const [clockNow, agentWait] = [this.#position(`:${CLOCK_NOW}`), this.#position(`:${AGENT_WAIT}`)];
    if (clockNow < 0 && agentWait < 0) return;
    const clockTimeGet = this.#import("clock_time_get", [I32, I64, I32]);
    if (clockNow >= 0) this.#replaceBody(clockNow, { locals: [], body: clockNowBody(clockTimeGet) });
    if (agentWait < 0) return;
    const pollOneoff = this.#import("poll_oneoff", [I32, I32, I32, I32]);
    const beforeWait: Instr[] = flush === undefined ? [] : [{ op: "call", funcIdx: flush }];
    this.#replaceBody(agentWait, agentWaitBody({ clockTimeGet, pollOneoff }, beforeWait));
  }
  /** `[] -> []`: `Math.random` starts from the host's entropy; the generator's state is never zero. */
  #seedRandom(): Instr[] {
    const state = this.#module.globals.findIndex(({ name }) => name.endsWith(MATH_RANDOM_STATE));
    if (state < 0) return [];
    return [
      { op: "i32.const", value: HOST_AREA.word },
      { op: "i32.const", value: 8 },
      { op: "call", funcIdx: this.#import("random_get", [I32, I32]) },
      { op: "drop" },
      { op: "i32.const", value: HOST_AREA.word },
      { op: "i64.load", align: 3, offset: 0 },
      { op: "i64.const", value: 1n },
      { op: "i64.or" },
      { op: "global.set", index: state },
    ];
  }
  /** Where the function is whose name ends so; -1 when the program has none. */
  #position(nameEnd: string): number {
    return this.#module.functions.findIndex(({ name }) => name.endsWith(nameEnd));
  }
  #replaceBody(position: number, code: Pick<WasmFunction, "locals" | "body">): void {
    const { functions } = this.#module;
    functions[position] = { ...functions[position]!, ...code };
  }

  #flush(): FuncHandle {
    const { globals } = this.#module;
    const fdWrite = this.#import("fd_write", [I32, I32, I32, I32]);
    const writeBytes = this.#define("__write_bytes", { params: [I32], results: [] }, writeBytesBody(fdWrite));
    const flushed =
      globals.push({ name: "__stdout_flushed", type: I32, mutable: true, init: [{ op: "i32.const", value: 0 }] }) - 1;
    // Not the exports: on linear memory they are for a caller outside, and a program that waits is still running.
    const [prepare, char] = [PREPARE, CHAR].map((name) => this.#module.imports.length + this.#position(name)) as [
      number,
      number,
    ];
    return this.#define(
      "__stdout_flush",
      { params: [], results: [] },
      flushBody({ prepare, char, writeBytes }, flushed),
    );
  }

  /** The export behind a function that flushes when the exported one ends. */
  #flushing({ name, desc }: WasmExport, flush: FuncHandle): WasmExport {
    const { types, functions, imports, tags } = this.#module;
    const callee = functions[physicalFunctionIndex(this.#module, desc.index) - imports.length]!;
    const { params, results } = types[callee.typeIdx] as FuncTypeDef;
    const flushed: Instr = { op: "call", funcIdx: flush };
    const body: Instr[] = [
      ...params.map((_, index): Instr => ({ op: "local.get", index })),
      { op: "call", funcIdx: desc.index },
      flushed,
      { op: "return" },
    ];
    const handlers = tags.map(({ typeIdx }, tagIdx) => ({
      kind: "catch" as const,
      tagIdx,
      payloadType: (types[typeIdx] as FuncTypeDef).params[0],
      body: [flushed, { op: "throw", tagIdx }] as Instr[],
    }));
    const guarded = handlers.length
      ? [buildStandardTryTable({ kind: "empty" }, body, handlers), { op: "unreachable" } as const]
      : body;
    return {
      name,
      desc: { kind: "func", index: this.#define(name, { params, results }, { locals: [], body: guarded }) },
    };
  }

  #signature(signature: FuncTypeDef): number {
    return this.#module.types.push(signature) - 1;
  }

  #define(
    name: string,
    signature: Pick<FuncTypeDef, "params" | "results">,
    { locals, body }: Pick<WasmFunction, "locals" | "body">,
  ): FuncHandle {
    const handle = mintDefinedFunc(this.#module);
    commitDefinedFuncOrdinal(this.#module, handle);
    const typeIdx = this.#signature({ kind: "func", ...signature });
    this.#module.functions.push({ name, typeIdx, locals, body, exported: false });
    return handle;
  }

  /** A call of the host that answers an error number. Every function the module names by its place moves up by one. */
  #import(name: string, params: ValType[]): FuncHandle {
    const module = this.#module;
    const imported = module.imports.length;
    const moved = (handle: FuncHandle): FuncHandle => (inLiveShiftRange(handle, imported) ? handle + 1 : handle);
    const seen = new WeakSet<Instr>();
    const move = (instr: Instr): void => {
      if (!("funcIdx" in instr) || seen.has(instr)) return;
      seen.add(instr);
      instr.funcIdx = moved(instr.funcIdx);
    };
    const arrays = new WeakSet<readonly Instr[]>();
    for (const { body } of module.functions) walkInstructionDag(body, move, arrays);
    for (const { init } of module.globals) walkInstructionDag(init, move, arrays);
    module.elements = module.elements.map((row) => ({ ...row, funcIndices: row.funcIndices.map(moved) }));
    module.declaredFuncRefs = module.declaredFuncRefs.map(moved);
    module.exports = module.exports.map((entry) =>
      entry.desc.kind === "func" ? { ...entry, desc: { ...entry.desc, index: moved(entry.desc.index) } } : entry,
    );
    const typeIdx = this.#signature({ kind: "func", params, results: [I32] });
    module.imports.push({ module: WASI, name, desc: { kind: "func", typeIdx } });
    return imported;
  }
}
