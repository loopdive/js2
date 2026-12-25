// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The functions of `system-calls.ts` in a command: each hands its numbers to the call of the host. */
import type { FuncHandle, Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import {
  HOST_CALL_PARAMETERS,
  SHARED_MEMORY_COPIES,
  systemContract,
  type SystemContract,
  type SystemHostCall,
} from "../../../shared/contracts/system-calls.js";
import { counterLoopInstrs, i32Local, localGet } from "../../wasmgc/values/emit-idioms.js";

/** The calls that a reader of the output sees the effect of, or that may wait for one: the text so far goes first. */
const AFTER_OUTPUT: ReadonlySet<SystemHostCall> = new Set(["fd_read", "fd_write", "poll_oneoff"]);

export const SYSTEM_HOST_CALLS = Object.keys(HOST_CALL_PARAMETERS) as SystemHostCall[];

/** The calls as the module imports them. */
export const SYSTEM_SIGNATURES = Object.fromEntries(
  SYSTEM_HOST_CALLS.map((name) => {
    const params = HOST_CALL_PARAMETERS[name].map((kind): ValType => ({ kind }));
    return [name, { params, results: [{ kind: "i32" }] }];
  }),
) as Readonly<Record<SystemHostCall, { readonly params: ValType[]; readonly results: ValType[] }>>;

const [DATA, FROM, ADDRESS, COUNT, INDEX] = [0, 1, 2, 3, 4];
const sum = (left: number, right: number): Instr[] => [localGet(left), localGet(right), { op: "i32.add" }];

/** (#9485) The body of each function that copies bytes: `linear` data lies in the same memory, from its address on. */
export function sharedMemoryCopies(
  data: "linear" | { readonly typeIdx: number },
): Readonly<Record<keyof typeof SHARED_MEMORY_COPIES, { locals: LocalDef[]; body: Instr[] }>> {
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
  const element: Instr[] = [localGet(DATA), ...sum(FROM, INDEX)];
  const each = (body: Instr[]) => ({
    locals: [i32Local("index")],
    body: counterLoopInstrs({ i: INDEX, bound: [localGet(COUNT)], body }),
  });
  const place = { align: 0, offset: 0 };
  return {
    load_bytes: each([
      ...element,
      ...sum(ADDRESS, INDEX),
      { op: "i32.load8_u", ...place },
      { op: "array.set", typeIdx: data.typeIdx },
    ]),
    store_bytes: each([
      ...sum(ADDRESS, INDEX),
      ...element,
      { op: "array.get_u", typeIdx: data.typeIdx },
      { op: "i32.store8", ...place },
    ]),
  };
}

/** The body of each function but the copies'; `flushed` hands the printed text over. */
export function systemBodies(
  call: (name: SystemHostCall) => FuncHandle,
  flushed: Instr[],
): ReadonlyMap<SystemContract, Instr[]> {
  const asked = (name: SystemHostCall): Instr[] => [
    ...(AFTER_OUTPUT.has(name) ? flushed : []),
    ...HOST_CALL_PARAMETERS[name].flatMap((type, index): Instr[] => [
      localGet(index),
      { op: `${type}.trunc_sat_f64_s` },
    ]),
    { op: "call", funcIdx: call(name) },
    { op: "f64.convert_i32_u" },
  ];
  const address: Instr[] = [localGet(0), { op: "i32.trunc_sat_f64_s" }];
  return new Map<SystemContract, Instr[]>([
    ...SYSTEM_HOST_CALLS.map((name) => [systemContract(name), asked(name)] as const),
    [systemContract("load"), [...address, { op: "i32.load8_u", align: 0, offset: 0 }, { op: "f64.convert_i32_u" }]],
    [
      systemContract("store"),
      [
        ...address,
        localGet(1),
        { op: "i32.trunc_sat_f64_s" },
        { op: "i32.store8", align: 0, offset: 0 },
        { op: "f64.const", value: 0 },
      ],
    ],
  ]);
}
