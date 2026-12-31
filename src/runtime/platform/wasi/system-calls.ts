// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The functions of `system-calls.ts` in a command: each hands its numbers to the call of the host. */
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import {
  HOST_CALL_PARAMETERS,
  hostParameterType,
  systemContract,
  type ByteCopy,
  type SystemContract,
  type SystemHostCall,
} from "../../../shared/contracts/system-calls.js";
import {
  i32Const,
  i32Local,
  i64Const,
  ifEmpty,
  increment,
  localGet,
  localSet,
} from "../../wasmgc/values/emit-idioms.js";
import { COPY_LOCALS, type CopyBody, copyInWords } from "./copy-in-words.js";
import { NANOSECONDS } from "./host-time.js";

/** The module that a WASI host provides its functions in. */
export const WASI = "wasi_snapshot_preview1";

/** The calls that a reader of the output sees the effect of, or that may wait for one: the text so far goes first. */
const AFTER_OUTPUT: ReadonlySet<SystemHostCall> = new Set(["fd_pwrite", "fd_read", "fd_write", "poll_oneoff"]);

export const SYSTEM_HOST_CALLS = Object.keys(HOST_CALL_PARAMETERS) as SystemHostCall[];

/** The calls as the module imports them. */
export const SYSTEM_SIGNATURES = Object.fromEntries(
  SYSTEM_HOST_CALLS.map((name) => {
    const params = HOST_CALL_PARAMETERS[name].map((parameter): ValType => ({ kind: hostParameterType(parameter) }));
    return [name, { params, results: [{ kind: "i32" }] }];
  }),
) as Readonly<Record<SystemHostCall, { readonly params: ValType[]; readonly results: ValType[] }>>;

const { data: DATA, from: FROM, address: ADDRESS, count: COUNT, index: INDEX, word: WORD } = COPY_LOCALS;
const sum = (left: number, right: number): Instr[] => [localGet(left), localGet(right), { op: "i32.add" }];

/** (#9485) The body of each function that copies bytes: `linear` data lies in the same memory, from its address on. */
export function sharedMemoryCopies(
  data: "linear" | { readonly typeIdx: number },
  simd = false,
): Readonly<Record<ByteCopy, CopyBody>> {
  if (data === "linear") {
    const copied = (to: Instr[], from: Instr[]) => ({
      locals: [],
      body: [...to, ...from, localGet(COUNT), { op: "memory.copy" } as const],
    });
    return {
      load_bytes: copied(sum(DATA, FROM), [localGet(ADDRESS)]),
      store_bytes: copied([localGet(ADDRESS)], sum(DATA, FROM)),
    };
  }
  // A GC array only exposes single elements. Group them into one unaligned memory access.
  const width = simd ? 16 : 8;
  const place = { align: 0, offset: 0 };
  const address = sum(ADDRESS, INDEX);
  const element = (byte: number): Instr[] => [
    localGet(DATA),
    ...sum(FROM, INDEX),
    ...(byte === 0 ? [] : [i32Const(byte), { op: "i32.add" } as const]),
  ];
  /** The place of a byte in a word, as the operand of a shift. */
  const bits = (byte: number): Instr => i64Const(BigInt(8 * byte));
  const copied = (word: Instr[], byte: Instr[]) => copyInWords(width, simd ? "v128" : "i64", word, byte);
  const extract = (lane: number): Instr[] =>
    simd ? [{ op: "i8x16.extract_lane_u", lane }] : [bits(lane), { op: "i64.shr_u" }, { op: "i32.wrap_i64" }];
  const pack = (lane: number): Instr[] =>
    simd
      ? [lane === 0 ? { op: "i8x16.splat" } : { op: "i8x16.replace_lane", lane }]
      : [{ op: "i64.extend_i32_u" }, bits(lane), { op: "i64.shl" }, ...(lane === 0 ? [] : [{ op: "i64.or" } as const])];
  const bytesOfWord = [...Array(width).keys()];
  const store: Instr = { op: "array.set", typeIdx: data.typeIdx };
  const load: Instr = { op: "array.get_u", typeIdx: data.typeIdx };
  return {
    load_bytes: copied(
      [
        ...address,
        { op: simd ? "v128.load" : "i64.load", ...place },
        localSet(WORD),
        ...bytesOfWord.flatMap((byte): Instr[] => [...element(byte), localGet(WORD), ...extract(byte), store]),
      ],
      [...element(0), ...address, { op: "i32.load8_u", ...place }, store],
    ),
    store_bytes: copied(
      [
        ...address,
        ...bytesOfWord.flatMap((byte): Instr[] => [...element(byte), load, ...pack(byte)]),
        { op: simd ? "v128.store" : "i64.store", ...place },
      ],
      [...address, ...element(0), load, { op: "i32.store8", ...place }],
    ),
  };
}

/**
 * (#9503) `[] -> []`, behind `poll_oneoff(subscriptions, events, 2, size)`: where its second subscription alone came to
 * an end, the time limit of `waitFor` in `src/stdlib/system/streams.ts`, `passBy` lets that time pass.
 */
const timePassed = (passBy: Instr[]): Instr[] => {
  const [subscriptions, events, count, size] = [0, 1, 2, 3];
  const load = (
    address: number,
    op: "i32.load" | "i32.load8_u" | "i64.load",
    offset: number,
    align: number,
  ): Instr[] => [localGet(address), { op: "i32.trunc_sat_f64_s" }, { op, align, offset }];
  return [
    localGet(count),
    { op: "f64.const", value: 2 },
    { op: "f64.eq" },
    ...load(size, "i32.load", 0, 2),
    i32Const(1),
    { op: "i32.eq" },
    { op: "i32.and" },
    // The type of the event: zero is a clock.
    ...load(events, "i32.load8_u", 10, 0),
    { op: "i32.eqz" },
    { op: "i32.and" },
    ifEmpty<Instr>([
      ...load(subscriptions, "i64.load", 48 + 24, 3),
      { op: "f64.convert_i64_u" },
      { op: "f64.const", value: NANOSECONDS },
      { op: "f64.div" },
      ...passBy,
    ]),
  ];
};

/** The upper bit of each byte in a word. */
const NOT_ASCII = BigInt.asIntN(64, 0x8080808080808080n);

/** (#10776) `(address, count) -> length`, the bytes in front of the first that is not ASCII. */
function asciiLength(): CopyBody {
  const [address, end, at] = [2, 3, 4];
  const whole = (local: number): Instr[] => [localGet(local), { op: "i32.trunc_sat_f64_s" }];
  /** Goes on over `width` bytes at a time as long as there are so many and `isForeign` answers 0 for them. */
  const skip = (width: number, isForeign: Instr[]): Instr => ({
    op: "block",
    blockType: { kind: "empty" },
    body: [
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          localGet(end),
          localGet(at),
          { op: "i32.sub" },
          i32Const(width),
          { op: "i32.lt_s" },
          { op: "br_if", depth: 1 },
          localGet(at),
          ...isForeign,
          { op: "br_if", depth: 1 },
          ...increment(at, width),
          { op: "br", depth: 0 },
        ],
      },
    ],
  });
  const place = { align: 0, offset: 0 };
  return {
    locals: [i32Local("address"), i32Local("end"), i32Local("at")],
    body: [
      ...whole(0),
      localSet(address),
      ...whole(1),
      localGet(address),
      { op: "i32.add" },
      localSet(end),
      localGet(address),
      localSet(at),
      skip(8, [{ op: "i64.load", ...place }, i64Const(NOT_ASCII), { op: "i64.and" }, i64Const(0n), { op: "i64.ne" }]),
      skip(1, [{ op: "i32.load8_u", ...place }, i32Const(0x80), { op: "i32.ge_u" }]),
      localGet(at),
      localGet(address),
      { op: "i32.sub" },
      { op: "f64.convert_i32_u" },
    ],
  };
}

/**
 * The body of each function but the copies'. One that makes a call of the host is there only if `calls` has that call.
 * `flushed` hands the printed text over, `passBy` lets time pass where a clock needs it.
 */
export function systemBodies(
  calls: readonly string[],
  call: (name: SystemHostCall) => FuncHandle,
  flushed: Instr[],
  passBy?: Instr[],
): ReadonlyMap<SystemContract, CopyBody> {
  const asked = (name: SystemHostCall): Instr[] => [
    ...(AFTER_OUTPUT.has(name) ? flushed : []),
    ...HOST_CALL_PARAMETERS[name].flatMap((parameter, index): Instr[] =>
      parameter === "i64 at"
        ? [localGet(index), { op: "i32.trunc_sat_f64_s" }, { op: "i64.load", align: 0, offset: 0 }]
        : [localGet(index), { op: `${parameter}.trunc_sat_f64_s` }],
    ),
    { op: "call", funcIdx: call(name) },
    { op: "f64.convert_i32_u" },
    ...(passBy && name === "poll_oneoff" ? timePassed(passBy) : []),
  ];
  const address: Instr[] = [localGet(0), { op: "i32.trunc_sat_f64_s" }];
  const loaded = (op: "i32.load8_u" | "i32.load"): Instr[] => [
    ...address,
    { op, align: 0, offset: 0 },
    { op: "f64.convert_i32_u" },
  ];
  const storedWord: Instr[] = [
    ...address,
    localGet(1),
    { op: "i32.trunc_sat_f64_u" },
    { op: "i32.store", align: 0, offset: 0 },
    { op: "f64.const", value: 0 },
  ];
  const withoutLocals = (body: Instr[]): CopyBody => ({ locals: [], body });
  return new Map([
    ...SYSTEM_HOST_CALLS.filter((name) => calls.includes(name)).map((name): [SystemContract, CopyBody] => [
      systemContract(name),
      withoutLocals(asked(name)),
    ]),
    [systemContract("load"), withoutLocals(loaded("i32.load8_u"))],
    [systemContract("load_word"), withoutLocals(loaded("i32.load"))],
    [systemContract("store_word"), withoutLocals(storedWord)],
    [systemContract("ascii_length"), asciiLength()],
  ]);
}
