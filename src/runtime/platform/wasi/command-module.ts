// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8920) A compiled program as a WASI command. The program itself is the same in every environment and closed: it
 * keeps what it prints, exports its start-up and answers what time it is by itself. This turns the finished module,
 * whose objects are lowered already, into one a WASI host runs: `_start` in place of the start-up export, the host's
 * clock and entropy in place of the program's own, and printed text handed over when the program waits and when `_start`
 * or an exported function ends, also by an exception. One that leaves `_start` is reported and ends the program. What a
 * trap or an endless loop leaves behind is not handed over. An exported function that is called first starts the program.
 */
import { buildStandardTryTable } from "../../../wasm/physical/exception-control.js";
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmExport, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { MATH_RANDOM_STATE } from "../../../wasm/physical/math-random.js";
import { HOST_EXIT, HOST_FLUSH, HOST_STATUS, STREAM } from "../../../shared/contracts/host-io.js";
import { sharedBytesStub } from "../../../shared/contracts/shared-bytes.js";
import { THREAD_ERROR_STREAM } from "../../../shared/contracts/thread-host.js";
import {
  SHARED_MEMORY_COPIES,
  SYSTEM_CONTRACTS,
  type SharedMemoryCopy,
  type SystemContract,
  hostModule,
  systemContract,
} from "../../../shared/contracts/system-calls.js";
import { THROWN_VALUE_EXPORTS } from "../../../shared/contracts/thrown-value-abi.js";
import { HOST_RANDOM } from "../../../shared/contracts/host-random.js";
import { AGENT_NOW, AGENT_REST, AGENT_WAIT, CLOCK_NOW } from "../../../shared/contracts/host-time.js";
import {
  START_UP,
  contractPosition,
  defineFunction,
  fillSlots,
  forwardedCall,
  importHostFunctions,
  openModule,
  position,
  replaceBody,
  signatureAt,
} from "../host-functions.js";
import { i32Const, ifEmpty, localGet } from "../../wasmgc/values/emit-idioms.js";
import { HOST_AREA } from "./host-area.js";
import { hostRandomBody } from "./host-random.js";
import { StillTime } from "../still-time.js";
import { agentNowBody, agentWaitBody, clockNowBody, hostTime, stillWait } from "./host-time.js";
import { textCopies } from "./text-copies.js";
import { SYSTEM_HOST_CALLS, SYSTEM_SIGNATURES, sharedMemoryCopies, systemBodies, WASI } from "./system-calls.js";
import { flushBody, writeBytesBody, writeTextBody } from "./stdout-flush.js";
import { thrownReportBody } from "./thrown-report.js";

/** What a closed program exports for whoever runs it, besides its start-up: the text it keeps. */
const PREPARE = "__stdout_prepare";
const CHAR = "__stdout_char";
const CLOSED_EXPORTS = new Set([START_UP, PREPARE, CHAR, ...Object.values(THROWN_VALUE_EXPORTS)]);
export const keptByCommand = ({ name }: WasmExport) => !CLOSED_EXPORTS.has(name);
/** Where it keeps the text: as it prints, and as `PREPARE` leaves it for `CHAR`. */
const TEXT = ["__stdout_acc", "__stdout_flat"];
const SLEEP = sharedBytesStub("sleep");
const ASKED = [CLOCK_NOW, AGENT_NOW, AGENT_WAIT, AGENT_REST, HOST_FLUSH, HOST_EXIT, HOST_STATUS, HOST_RANDOM];
/** (#10749) The program's functions that a command connects with its host. */
export const COMMAND_CONTRACTS = [...ASKED, ...SYSTEM_CONTRACTS, ...Object.values(SHARED_MEMORY_COPIES)].map(
  (contract) => ({ contract }),
);
/** What a WASI host looks for. */
const START = "_start";
const MEMORY = "memory";
const PAGE_BYTES = 0x10000;
/** The status of a command that ends by an exception. */
const FAILED = 1;
const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };
const NOTHING = { params: [], results: [] };

/** The calls of a host, each of which answers an error number, but the one that does not come back. */
const HOST_CALLS = {
  ...SYSTEM_SIGNATURES,
  clock_time_get: { params: [I32, I64, I32], results: [I32] },
  random_get: { params: [I32, I32], results: [I32] },
  proc_exit: { params: [I32], results: [] },
} satisfies Record<string, Pick<FuncTypeDef, "params" | "results">>;
type HostCall = keyof typeof HOST_CALLS;

/**
 * (#10012) The calls that the first functions of a compiled library stand for: it is finished before its programs are
 * known, and a program on it imports these in their place, so that no other index moves.
 */
const SLOTS = (Object.keys(HOST_CALLS) as HostCall[]).filter((name) => hostModule(name) === WASI);
export const COMMAND_SLOTS = SLOTS.length;

/** Where the memory ends that `program` shares with its host: on linear memory its objects start there. */
export function hostAreaEnd(program: Parameters<typeof contractPosition>[0]): number {
  const { end, system, waits } = HOST_AREA;
  const uses = (contract: SystemContract) => contractPosition(program, contract) !== undefined;
  if (uses(systemContract("poll_oneoff"))) return waits.start + waits.size;
  return SYSTEM_CONTRACTS.some(uses) ? system.start + system.size : end;
}

/** (#9485) Lets arrays of bytes, and texts (#10728), exchange their contents with the shared memory. */
export function connectCopies(module: PhysicalModuleStorage, simd = false): void {
  const { functions } = module;
  for (const [copy, name] of Object.entries(SHARED_MEMORY_COPIES) as [SharedMemoryCopy, string][]) {
    const at = contractPosition(module, name);
    if (at === undefined) continue;
    const [data] = signatureAt(module, functions[at]!.typeIdx).params;
    const storage = "typeIdx" in data! ? data : "linear";
    replaceBody(module, at, { ...sharedMemoryCopies(storage, simd), ...textCopies(storage) }[copy]);
  }
}

export interface CommandOptions {
  /** (#9503) Its clocks stand still while it runs. */
  readonly hidesTime: boolean;
  /** (#10123) Another program starts it on a thread, and learns what it throws. */
  readonly isThread: boolean;
}

const ORDINARY: CommandOptions = { hidesTime: false, isThread: false };

/** `program` belongs to its command afterwards: the functions its instructions name are renumbered in place. */
export const toWasiCommand = <M extends PhysicalModuleStorage>(program: M, options: CommandOptions): M =>
  commandOf(program, options);

/** The command of `program` on a library that {@link withCommandSlots} made. Also what that holds is in its memory. */
export const onCommandSlots = <M extends PhysicalModuleStorage>(program: M): M => commandOf(program, ORDINARY, SLOTS);

function commandOf<M extends PhysicalModuleStorage>(
  program: M,
  options: CommandOptions,
  slots?: readonly HostCall[],
): M {
  const module = openModule(program);
  if (!module.memories.length) module.memories = [{ min: Math.ceil(hostAreaEnd(module) / PAGE_BYTES) }];
  new CommandModule(module, options, slots).build();
  return module;
}

/**
 * The finished `library` for commands, behind its {@link COMMAND_SLOTS}: what it asks its host is connected already. It
 * works in the memory of its program and has none itself.
 */
export function withCommandSlots<M extends PhysicalModuleStorage>(library: M): M {
  const module = openModule(library);
  new CommandModule(module, ORDINARY, SLOTS).connectLibrary();
  fillSlots(module, 0);
  return module;
}

class CommandModule {
  readonly #module: PhysicalModuleStorage;
  /** Where the program's own functions stand that ask the host, each absent where the program does not ask. */
  readonly #clockNow: number | undefined;
  readonly #agentNow: number | undefined;
  readonly #agentWait: number | undefined;
  readonly #agentRest: number | undefined;
  readonly #hostFlush: number | undefined;
  readonly #hostExit: number | undefined;
  readonly #hostStatus: number | undefined;
  readonly #hostRandom: number | undefined;
  readonly #randomState: number | undefined;
  readonly #prints: boolean;
  readonly #calls: readonly HostCall[];
  /** What the program's one exception tag carries; absent where nothing throws. */
  readonly #thrown: ValType[] | undefined;

  constructor(
    module: PhysicalModuleStorage,
    private readonly options: CommandOptions,
    /** Of a library and of a program on one: the calls it imports, in this order. Any other imports those it needs. */
    private readonly slots?: readonly HostCall[],
  ) {
    if (module.imports.length || module.startFuncIdx !== undefined)
      throw new Error("wasi command: the program must be closed and export its start-up");
    const taken = module.exports.find(({ name }) => name === START || name === MEMORY);
    if (taken) throw new Error(`a WASI command exports its own \`${taken.name}\`: rename the export of that name`);
    this.#module = module;
    const { globals } = module;
    [
      this.#clockNow,
      this.#agentNow,
      this.#agentWait,
      this.#agentRest,
      this.#hostFlush,
      this.#hostExit,
      this.#hostStatus,
      this.#hostRandom,
    ] = ASKED.map((contract) => contractPosition(module, contract));
    // The realm it belongs to starts its name.
    this.#randomState = position(globals, MATH_RANDOM_STATE, (name) => name.endsWith(MATH_RANDOM_STATE));
    this.#prints = position(module.functions, PREPARE) !== undefined;
    if (module.tags.length > 1) throw new Error("wasi command: the program must throw all its values with one tag");
    const [tag] = module.tags;
    this.#thrown = tag && signatureAt(module, tag.typeIdx).params;
    this.#calls = slots ?? this.#neededCalls();
  }

  connectLibrary(): void {
    this.#connect();
    if (this.#hostStatus !== undefined) this.#connectStatus();
  }

  /**
   * Connects the functions that ask the host with its calls. A program on a library does that too: what the library holds
   * of it stays as it is there, for the program has no code of those functions.
   */
  #connect() {
    const module = this.#module;
    const call = this.#importHostCalls();
    const writeBytes = this.#prints || this.#thrown ? this.#writeBytes(call) : undefined;
    const flush = this.#prints ? this.#flush(writeBytes!) : undefined;
    const flushed: Instr[] = flush === undefined ? [] : [i32Const(STREAM.output), { op: "call", funcIdx: flush }];
    const time =
      this.options.hidesTime && this.#asksTime ? new StillTime(module, hostTime(call("clock_time_get"))) : undefined;
    this.#connectTime(call, flushed, time);
    this.#connectHost(call, flush, flushed, time);
    this.#flushBeforeSleep(flushed);
    return { call, writeBytes, flushed, time };
  }

  build(): void {
    const module = this.#module;
    const { call, writeBytes, flushed, time } = this.#connect();
    const reported = this.#thrown && this.#reported(call, writeBytes!, this.#thrown);
    const start = this.#start([...this.#seedRandom(call), ...(time?.begin() ?? [])]);
    // The clock first: the first call starts the program, whose work it must not show.
    const before = [...(time?.called() ?? []), ...start];
    const command = [...start, ...this.#endWithStatus(call, flushed)];
    const own = module.exports.filter(keptByCommand);
    module.exports = [
      { name: MEMORY, desc: { kind: "memory", index: 0 } },
      ...own.map((entry) => (entry.desc.kind === "func" ? this.#flushing(entry, flushed, { before }) : entry)),
      this.#flushing(
        { name: START, desc: { kind: "func", index: this.#define(START, NOTHING, { locals: [], body: command }) } },
        flushed,
        { onThrow: reported },
      ),
    ];
  }

  /** Runs `first` and the program's start, where it has one; nothing the second time. */
  #start(first: Instr[]): Instr[] {
    const startUp = this.#exported(START_UP)?.desc.index;
    if (startUp !== undefined) first.push({ op: "call", funcIdx: startUp });
    if (first.length === 0) return [];
    const started = this.#module.globals.push({ name: "__started", type: I32, mutable: true, init: [i32Const(0)] }) - 1;
    const once: Instr[] = [i32Const(1), { op: "global.set", index: started }, ...first];
    const start = this.#define("__start_once", NOTHING, {
      locals: [],
      body: [{ op: "global.get", index: started }, { op: "i32.eqz" }, ifEmpty<Instr>(once)],
    });
    return [{ op: "call", funcIdx: start }];
  }

  /** Answers the global with the status that the program set. */
  #connectStatus(): number {
    const { globals } = this.#module;
    const status =
      this.#ofLibrary(globals, "__status") ??
      globals.push({ name: "__status", type: I32, mutable: true, init: [i32Const(0)] }) - 1;
    replaceBody(this.#module, this.#hostStatus, {
      locals: [],
      body: [
        localGet(0),
        { op: "i32.trunc_sat_f64_s" },
        { op: "global.set", index: status },
        { op: "f64.const", value: 0 },
      ],
    });
    return status;
  }

  /** `[] -> []`: (#9287) ends the program with the status it set, if any. */
  #endWithStatus(call: (name: HostCall) => FuncHandle, flushed: Instr[]): Instr[] {
    if (this.#hostStatus === undefined) return [];
    const status = this.#connectStatus();
    return [
      { op: "global.get", index: status },
      ifEmpty<Instr>([
        ...flushed,
        { op: "global.get", index: status },
        { op: "call", funcIdx: call("proc_exit") },
        { op: "unreachable" },
      ]),
    ];
  }

  #exported(name: string): WasmExport | undefined {
    return this.#module.exports.find((entry) => entry.name === name && entry.desc.kind === "func");
  }

  get #waits(): boolean {
    return (this.#agentWait ?? this.#agentRest) !== undefined;
  }

  get #asksTime(): boolean {
    return this.#waits || (this.#agentNow ?? this.#clockNow) !== undefined;
  }

  /** Imports the calls the program needs, in front of its own functions, and answers where each is. */
  #importHostCalls(): (name: HostCall) => FuncHandle {
    const calls = this.#calls;
    importHostFunctions(
      this.#module,
      calls.map((name) => ({ module: hostModule(name), name, ...HOST_CALLS[name] })),
    );
    return (name) => calls.indexOf(name);
  }

  #neededCalls(): HostCall[] {
    const [waits, throws] = [this.#waits, this.#thrown !== undefined];
    const needed: Partial<Record<HostCall, boolean>> = {
      fd_write: this.#prints || throws,
      poll_oneoff: this.#prints || throws || waits,
      clock_time_get: this.#asksTime,
      random_get: (this.#randomState ?? this.#hostRandom) !== undefined,
      proc_exit: throws || (this.#hostExit ?? this.#hostStatus) !== undefined,
    };
    const asked = new Set<HostCall>(
      SYSTEM_HOST_CALLS.filter((name) => contractPosition(this.#module, systemContract(name)) !== undefined),
    );
    return (Object.keys(HOST_CALLS) as HostCall[]).filter((name) => needed[name] || asked.has(name));
  }

  /** Gives the program's functions that ask for the time the host's, or `time` where that stands still. */
  #connectTime(call: (name: HostCall) => FuncHandle, flushed: Instr[], time: StillTime | undefined): void {
    const [clockTimeGet, pollOneoff] = [call("clock_time_get"), call("poll_oneoff")];
    const module = this.#module;
    replaceBody(module, this.#clockNow, time?.clockNow() ?? { locals: [], body: clockNowBody(clockTimeGet) });
    replaceBody(module, this.#agentNow, time?.agentNow() ?? { locals: [], body: agentNowBody(clockTimeGet) });
    for (const wait of [this.#agentWait, this.#agentRest]) {
      const code = time ? stillWait(time, pollOneoff, flushed) : agentWaitBody({ clockTimeGet, pollOneoff }, flushed);
      replaceBody(module, wait, code);
    }
  }

  /** Gives the program's functions that ask the host for anything else its answers. */
  #connectHost(
    call: (name: HostCall) => FuncHandle,
    flush: FuncHandle | undefined,
    flushed: Instr[],
    time: StillTime | undefined,
  ): void {
    const module = this.#module;
    replaceBody(module, this.#hostRandom, { locals: [], body: hostRandomBody(call("random_get")) });
    for (const [contract, body] of systemBodies(this.#calls, call, flushed, time?.passBy()))
      replaceBody(module, contractPosition(module, contract), { locals: [], body });
    connectCopies(this.#module);
    // Who hands text over has printed some, so there is a flush.
    replaceBody(module, this.#hostFlush, {
      locals: [],
      body: [
        localGet(0),
        { op: "i32.trunc_sat_f64_s" },
        { op: "call", funcIdx: flush! },
        { op: "f64.const", value: 0 },
      ],
    });
    replaceBody(module, this.#hostExit, {
      locals: [],
      body: [
        ...flushed,
        localGet(0),
        { op: "i32.trunc_sat_f64_s" },
        { op: "call", funcIdx: call("proc_exit") },
        { op: "unreachable" },
      ],
    });
  }

  /** (#10123) What was printed can be read while the program sleeps until another thread wakes it. */
  #flushBeforeSleep(flushed: Instr[]): void {
    const { functions } = this.#module;
    const at = position(functions, SLEEP, (name) => name.endsWith(SLEEP));
    if (at === undefined || flushed.length === 0) return;
    const stub = functions[at]!;
    // The new function is what the host's stands for; whoever calls the old one prints first.
    const sleep = this.#define(stub.name, signatureAt(this.#module, stub.typeIdx), stub);
    functions[at] = {
      ...stub,
      name: "__flush_and_sleep",
      locals: [],
      body: [...flushed, localGet(0), localGet(1), { op: "call", funcIdx: sleep }],
    };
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

  /**
   * Where the library of the program has the entry `name` of a command. It stands before all of the program, which may use
   * the name too.
   */
  #ofLibrary(entries: readonly { readonly name: string }[], name: string): number | undefined {
    const at = this.slots ? entries.findIndex((entry) => entry.name === name) : -1;
    return at < 0 ? undefined : at;
  }

  #functionOfLibrary(name: string): FuncHandle | undefined {
    const { imports, functions } = this.#module;
    const at = this.#ofLibrary(functions, name);
    return at === undefined ? undefined : imports.length + at;
  }

  #writeBytes(call: (name: HostCall) => FuncHandle): FuncHandle {
    const name = "__write_bytes";
    const held = this.#functionOfLibrary(name);
    if (held !== undefined) return held;
    return this.#define(
      name,
      { params: [I32, I32], results: [I32] },
      writeBytesBody({ fdWrite: call("fd_write"), pollOneoff: call("poll_oneoff") }),
    );
  }

  /** The program's own function `name`. An export is for a caller outside, and a program that waits is still running. */
  #own(name: string): FuncHandle {
    return this.#module.imports.length + position(this.#module.functions, name)!;
  }

  #flush(writeBytes: FuncHandle): FuncHandle {
    const name = "__stdout_flush";
    const held = this.#functionOfLibrary(name);
    if (held !== undefined) return held;
    const { globals } = this.#module;
    const forget = TEXT.flatMap((name): Instr[] => {
      const index = position(globals, name)!;
      return [...globals[index]!.init, { op: "global.set", index }];
    });
    const writeText = this.#writeText("__write_printed", CHAR, writeBytes);
    return this.#define(
      name,
      { params: [I32], results: [] },
      flushBody({ prepare: this.#own(PREPARE), writeText }, forget),
    );
  }

  #writeText(name: string, char: string, writeBytes: FuncHandle): FuncHandle {
    return this.#define(
      name,
      { params: [I32, I32], results: [] },
      writeTextBody({ char: this.#own(char), writeBytes }),
    );
  }

  /** `[thrown] -> []`, and never past it: reports what nothing caught and ends the program. */
  #reported(call: (name: HostCall) => FuncHandle, writeBytes: FuncHandle, thrown: ValType[]): Instr[] {
    const { kind, unit } = THROWN_VALUE_EXPORTS;
    const reader = this.#exported(kind) && {
      open: this.#own(kind),
      writeText: this.#writeText("__write_thrown", unit, writeBytes),
    };
    const { locals, body, unreadable } = thrownReportBody(
      writeBytes,
      reader,
      this.options.isThread ? THREAD_ERROR_STREAM : STREAM.error,
    );
    // Reading a value may run a getter of the program, which may throw.
    const guarded = this.#catching([...body, { op: "return" }], [{ op: "drop" }, ...unreadable, { op: "return" }]);
    const report = this.#define("__report_thrown", { params: thrown, results: [] }, { locals, body: guarded });
    return [
      { op: "call", funcIdx: report },
      i32Const(FAILED),
      { op: "call", funcIdx: call("proc_exit") },
      { op: "unreachable" },
    ];
  }

  /** `body`, and `onThrow` with the value on the stack where it throws one; each leaves the function by itself. */
  #catching(body: Instr[], onThrow: Instr[]): Instr[] {
    if (!this.#thrown) return body;
    const [payloadType] = this.#thrown;
    return [
      buildStandardTryTable({ kind: "empty" }, body, [{ kind: "catch", tagIdx: 0, payloadType, body: onThrow }]),
      { op: "unreachable" },
    ];
  }

  /**
   * The export behind a function that begins with `before` and ends with `flushed` when the exported one does; then
   * `onThrow` has what it threw.
   */
  #flushing(
    entry: WasmExport,
    flushed: Instr[],
    { before = [], onThrow }: { before?: Instr[]; onThrow?: Instr[] },
  ): WasmExport {
    if (flushed.length === 0 && before.length === 0 && onThrow === undefined) return entry;
    const { signature, call } = forwardedCall(this.#module, entry);
    const body: Instr[] = [...before, ...call, ...flushed, { op: "return" }];
    const guarded = this.#catching(body, [...flushed, ...(onThrow ?? [{ op: "throw", tagIdx: 0 } as const])]);
    const index = this.#define(entry.name, signature, { locals: [], body: guarded });
    return { name: entry.name, desc: { kind: "func", index } };
  }

  #define(
    name: string,
    signature: Pick<FuncTypeDef, "params" | "results">,
    code: Pick<WasmFunction, "locals" | "body">,
  ): FuncHandle {
    return defineFunction(this.#module, name, signature, code);
  }
}
