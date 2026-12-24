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
import { liveFunctionShifter } from "../../../wasm/physical/live-function-shift.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmExport, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { MATH_RANDOM_STATE } from "../../../wasm/physical/math-random.js";
import { AGENT_NOW, AGENT_WAIT, CLOCK_NOW } from "../../../shared/contracts/host-time.js";
import { HOST_AREA } from "./host-area.js";
import { agentNowBody, agentWaitBody, clockNowBody } from "./host-time.js";
import { flushBody, writeBytesBody } from "./stdout-flush.js";

const WASI = "wasi_snapshot_preview1";
/** What a closed program exports for whoever runs it: its start-up, and the text it keeps. */
const START_UP = "__module_init";
const PREPARE = "__stdout_prepare";
const CHAR = "__stdout_char";
const CLOSED_EXPORTS: readonly string[] = [START_UP, PREPARE, CHAR];
/** Where it keeps the text: as it prints, and as `PREPARE` leaves it for `CHAR`. */
const TEXT = ["__stdout_acc", "__stdout_flat"];
/** What a WASI host looks for. */
const START = "_start";
const MEMORY = "memory";
const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };

/** The calls of a host, each of which answers an error number. */
const HOST_CALLS = {
  fd_write: [I32, I32, I32, I32],
  poll_oneoff: [I32, I32, I32, I32],
  clock_time_get: [I32, I64, I32],
  random_get: [I32, I32],
} as const satisfies Record<string, readonly ValType[]>;
type HostCall = keyof typeof HOST_CALLS;

/** `program` belongs to its command afterwards: the functions its instructions name are renumbered in place. */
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
  /** Where the program's own functions stand that ask the host, each absent where the program does not ask. */
  readonly #clockNow: number | undefined;
  readonly #agentNow: number | undefined;
  readonly #agentWait: number | undefined;
  readonly #randomState: number | undefined;
  readonly #prints: boolean;

  constructor(module: PhysicalModuleStorage) {
    if (module.imports.length || module.startFuncIdx !== undefined)
      throw new Error("wasi command: the program must be closed and export its start-up");
    const taken = module.exports.find(({ name }) => name === START || name === MEMORY);
    if (taken) throw new Error(`a WASI command exports its own \`${taken.name}\`: rename the export of that name`);
    this.#module = module;
    const { functions, globals } = module;
    [this.#clockNow, this.#agentNow, this.#agentWait] = [CLOCK_NOW, AGENT_NOW, AGENT_WAIT].map((contract) =>
      position(functions, `:${contract}`),
    );
    this.#randomState = position(globals, MATH_RANDOM_STATE);
    this.#prints = this.#exported(PREPARE) !== undefined;
  }

  build(): void {
    const module = this.#module;
    const call = this.#importHostCalls();
    const flush = this.#prints ? this.#flush(call) : undefined;
    this.#connectClock(call, flush);
    const startUp = this.#exported(START_UP)?.desc.index;
    const run: Instr[] = startUp === undefined ? [] : [{ op: "call", funcIdx: startUp }];
    const start = this.#define(
      START,
      { params: [], results: [] },
      { locals: [], body: [...this.#seedRandom(call), ...run] },
    );
    const own = module.exports.filter(({ name }) => !CLOSED_EXPORTS.includes(name));
    module.exports = [
      { name: MEMORY, desc: { kind: "memory", index: 0 } },
      ...[...own, { name: START, desc: { kind: "func" as const, index: start } }].map((entry) =>
        flush === undefined || entry.desc.kind !== "func" ? entry : this.#flushing(entry, flush),
      ),
    ];
  }

  #exported(name: string): WasmExport | undefined {
    return this.#module.exports.find((entry) => entry.name === name && entry.desc.kind === "func");
  }

  /** Imports the calls the program needs, in front of its own functions, and answers where each is. */
  #importHostCalls(): (name: HostCall) => FuncHandle {
    const waits = this.#agentWait !== undefined;
    const needed: Readonly<Record<HostCall, boolean>> = {
      fd_write: this.#prints,
      poll_oneoff: this.#prints || waits,
      clock_time_get: waits || this.#agentNow !== undefined || this.#clockNow !== undefined,
      random_get: this.#randomState !== undefined,
    };
    const module = this.#module;
    const calls = (Object.keys(HOST_CALLS) as HostCall[]).filter((name) => needed[name]);
    for (const name of calls) {
      const typeIdx = this.#signature({ kind: "func", params: [...HOST_CALLS[name]], results: [I32] });
      module.imports.push({ module: WASI, name, desc: { kind: "func", typeIdx } });
    }
    const shift = liveFunctionShifter(0, calls.length);
    const moved = (handle: FuncHandle): FuncHandle => (inLiveShiftRange(handle, 0) ? handle + calls.length : handle);
    for (const { body } of module.functions) shift(body);
    for (const { init } of module.globals) shift(init);
    module.elements = module.elements.map((row) => ({ ...row, funcIndices: row.funcIndices.map(moved) }));
    module.declaredFuncRefs = module.declaredFuncRefs.map(moved);
    module.exports = module.exports.map((entry) =>
      entry.desc.kind === "func" ? { ...entry, desc: { ...entry.desc, index: moved(entry.desc.index) } } : entry,
    );
    return (name) => calls.indexOf(name);
  }

  /** Gives the program's functions that ask for the time the host's answers. */
  #connectClock(call: (name: HostCall) => FuncHandle, flush: FuncHandle | undefined): void {
    const [clockTimeGet, pollOneoff] = [call("clock_time_get"), call("poll_oneoff")];
    const beforeWait: Instr[] = flush === undefined ? [] : [{ op: "call", funcIdx: flush }];
    this.#replaceBody(this.#clockNow, { locals: [], body: clockNowBody(clockTimeGet) });
    this.#replaceBody(this.#agentNow, { locals: [], body: agentNowBody(clockTimeGet) });
    this.#replaceBody(this.#agentWait, agentWaitBody({ clockTimeGet, pollOneoff }, beforeWait));
  }

  #replaceBody(at: number | undefined, code: Pick<WasmFunction, "locals" | "body">): void {
    const { functions } = this.#module;
    if (at !== undefined) functions[at] = { ...functions[at]!, ...code };
  }

  /** `[] -> []`: `Math.random` starts from the host's entropy; the generator's state is never zero. */
  #seedRandom(call: (name: HostCall) => FuncHandle): Instr[] {
    if (this.#randomState === undefined) return [];
    return [
      { op: "i32.const", value: HOST_AREA.word },
      { op: "i32.const", value: 8 },
      { op: "call", funcIdx: call("random_get") },
      { op: "drop" },
      { op: "i32.const", value: HOST_AREA.word },
      { op: "i64.load", align: 3, offset: 0 },
      { op: "i64.const", value: 1n },
      { op: "i64.or" },
      { op: "global.set", index: this.#randomState },
    ];
  }

  #flush(call: (name: HostCall) => FuncHandle): FuncHandle {
    const { globals, functions, imports } = this.#module;
    const writeBytes = this.#define(
      "__write_bytes",
      { params: [I32], results: [I32] },
      writeBytesBody({ fdWrite: call("fd_write"), pollOneoff: call("poll_oneoff") }),
    );
    const forget = TEXT.flatMap((name): Instr[] => {
      const index = position(globals, name)!;
      return [...globals[index]!.init, { op: "global.set", index }];
    });
    // Not the exports: on linear memory they are for a caller outside, and a program that waits is still running.
    const [prepare, char] = [PREPARE, CHAR].map((name) => imports.length + position(functions, name)!);
    return this.#define(
      "__stdout_flush",
      { params: [], results: [] },
      flushBody({ prepare: prepare!, char: char!, writeBytes }, forget),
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
}

/** Where the one entry of that name is; undefined when there is none. A name that starts with a colon ends a realm's. */
function position(rows: readonly { readonly name: string }[], sought: string): number | undefined {
  const isIt = sought.startsWith(":") ? (name: string) => name.endsWith(sought) : (name: string) => name === sought;
  const found = rows.flatMap(({ name }, at) => (isIt(name) ? [at] : []));
  if (found.length > 1) throw new Error(`wasi command: more than one ${sought}`);
  return found[0];
}
