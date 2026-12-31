// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Counts what a finished module does in a training run (#10701): a copy of it gets a second memory with a counter for each
 * site, and the program runs on sample data. Counts guide the layout of the code, never what it means.
 */
import { Reader } from "../wasm/code-immediates.js";
import type { inspectWasmCode } from "./branch-hints.js";
import { WasmEncoder } from "./encoder.js";
import { OP, SECTION } from "./opcodes.js";
import { MODULE_HEADER } from "./wasm-sections.js";

/** A run of the program on sample data. It gets the exports of a new instance. */
export type Workload = (exports: WebAssembly.Exports) => void;
/** `"start"` for a module that initializes itself when it is instantiated. */
export type Initialization = Workload | "start";
/** How often a test held and failed, for each workload once with the initialization and once warm. */
export interface Edge {
  readonly then: number[];
  readonly otherwise: number[];
}
export interface EdgeRow {
  readonly j: number;
  readonly name: string;
  readonly edges: Edge[];
}
type Code = ReturnType<typeof inspectWasmCode>;
/** What counts site `index` in front of its instruction. `memory` is the one of the counters. */
type Probe = (index: number, memory: number) => Uint8Array;

const COUNTERS = "__training_counts";
const PAGE = 65536;
const COUNTER_BYTES = 8;
const MULTIPLE_MEMORIES = 0x40;
const ALIGNED = 3;
const I32 = 0x7f;

const encoded = (write: (out: WasmEncoder) => void): Uint8Array => {
  const out = new WasmEncoder();
  write(out);
  return out.finish();
};

function increment(out: WasmEncoder, counter: number, memory: number): void {
  const address = (): void => {
    out.byte(OP.i32_const);
    out.i32(counter * COUNTER_BYTES);
  };
  // A flag in the alignment announces the index of a memory. The first one needs none.
  const place = (): void => {
    out.byte(memory ? MULTIPLE_MEMORIES | ALIGNED : ALIGNED);
    if (memory) out.u32(memory);
    out.u32(0);
  };
  address();
  address();
  out.byte(OP.i64_load);
  place();
  out.byte(OP.i64_const);
  out.i64(1n);
  out.bytes([OP.i64_add, OP.i64_store]);
  place();
}

/** Counts how often control comes by. */
export const countVisits: Probe = (index, memory) => encoded((out) => increment(out, index * 2 + 1, memory));

/** Counts both answers of the condition on the stack, and leaves it there. */
export const countAnswers: Probe = (index, memory) =>
  encoded((out) => {
    out.bytes([OP.if, I32]);
    increment(out, index * 2 + 1, memory);
    out.bytes([OP.i32_const, 1, OP.else]);
    increment(out, index * 2, memory);
    out.bytes([OP.i32_const, 0, OP.end]);
  });

/** The counters of each workload, first with the initialization, then for a second run alone. */
function countedRuns(module: WebAssembly.Module, workloads: readonly Workload[], size: number, start?: Initialization) {
  return workloads.flatMap((run) => {
    const { exports } = new WebAssembly.Instance(module);
    if (start !== "start") start?.(exports);
    const values = new BigUint64Array((exports[COUNTERS] as WebAssembly.Memory).buffer, 0, size);
    run(exports);
    const first = values.slice();
    values.fill(0n);
    run(exports);
    return [first, values.slice()];
  });
}

/** The code section of `training`, with a probe in front of each of the `offsets` of its functions. */
function withProbes(functions: Code["functions"], memory: number, probe: Probe): Uint8Array {
  let count = 0;
  return encoded((out) =>
    out.vector(functions, ({ body, offsets }) => {
      const counted = new WasmEncoder();
      let pos = 0;
      for (const offset of offsets) {
        counted.bytes(body.subarray(pos, offset));
        counted.bytes(probe(count++, memory));
        pos = offset;
      }
      counted.bytes(body.subarray(pos));
      out.sized(counted);
    }),
  );
}

/** The sections that stand behind the one of the memories. */
const BEHIND_MEMORY: readonly number[] = [
  SECTION.tag,
  SECTION.global,
  SECTION.export,
  SECTION.element,
  SECTION.dataCount,
  SECTION.code,
];

/** Counts at the `offsets` of the functions of `training`. The module has no imports: `inspectWasmCode` refuses them. */
export function recordEdges(
  training: Uint8Array,
  { parts, functions }: Code,
  workloads: readonly Workload[],
  start?: Initialization,
  probe: Probe = countAnswers,
): EdgeRow[] {
  if (parts.some(({ id }) => id === SECTION.start) !== (start === "start"))
    throw new Error("unexpected training initialization mode");
  // The counters come last, so that every load and store of the program keeps its memory.
  const memories = parts.find(({ id }) => id === SECTION.memory);
  const own = memories && new Reader(memories.payload);
  const memory = own?.u32() ?? 0;
  const sites = functions.reduce((sum, { offsets }) => sum + offsets.length, 0);
  const memorySection = encoded((out) => {
    out.u32(memory + 1);
    if (own) out.bytes(own.bytes.subarray(own.pos));
    out.byte(0);
    out.u32(Math.ceil((sites * 2 * COUNTER_BYTES) / PAGE));
  });
  const exported = new Reader(parts.find(({ id }) => id === SECTION.export)!.payload);
  const replaced = new Map<number, Uint8Array>([
    [SECTION.memory, memorySection],
    [SECTION.code, withProbes(functions, memory, probe)],
    [
      SECTION.export,
      encoded((out) => {
        out.u32(exported.u32() + 1);
        out.bytes(exported.bytes.subarray(exported.pos));
        out.name(COUNTERS);
        out.byte(2);
        out.u32(memory);
      }),
    ],
  ]);
  const sections = parts.map(({ id, payload }) => ({ id, payload: replaced.get(id) ?? payload }));
  if (!memories) {
    const place = sections.findIndex(({ id }) => BEHIND_MEMORY.includes(id));
    sections.splice(place, 0, { id: SECTION.memory, payload: memorySection });
  }
  const module = encoded((out) => {
    out.bytes(MODULE_HEADER);
    for (const { id, payload } of sections) out.section(id, (content) => content.bytes(payload));
  });
  const runs = countedRuns(new WebAssembly.Module(Uint8Array.from(module)), workloads, sites * 2, start);
  let at = 0;
  return functions
    .filter(({ offsets }) => offsets.length > 0)
    .map(({ j, name, offsets }) => ({
      j,
      name,
      edges: offsets.map(() => {
        const site = 2 * at++;
        return { then: runs.map((run) => Number(run[site + 1])), otherwise: runs.map((run) => Number(run[site])) };
      }),
    }));
}
