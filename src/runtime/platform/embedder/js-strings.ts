// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The JS ABI is attached after lowering. No host reference enters the program heap. */
import { EMBEDDER_PAGE_TEXT, READ_TEXT, WRITE_TEXT } from "../../../shared/contracts/page-abi.js";
import { JS_STRING, JS_STRING_LENGTH_MASK } from "../../../shared/contracts/quickjs-layout.js";
import {
  JS_STRING_MODULE,
  MAILBOX,
  JS_STRING_COPIES,
  JS_ARGUMENT,
  JS_SCALAR,
} from "../../../shared/contracts/text-copy-abi.js";
import { VALUE_BRIDGE_PREFIX as B } from "../../../shared/contracts/value-bridge-abi.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleStorage as Module } from "../../../wasm/physical/module-reservations.js";
import {
  counterLoopInstrs,
  localGet as get,
  localSet as set,
  i32Const as num,
} from "../../wasmgc/values/emit-idioms.js";
import { defineFunction, ensureGlobal, type HostFunction } from "../host-functions.js";

const REF = { kind: "externref" } as const;
const STRING = { kind: "ref_extern" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;
const empty = { kind: "empty" } as const;
const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });
const builtin = (name: string, params: readonly ValType[], result: ValType): HostFunction => ({
  module: JS_STRING_MODULE,
  name,
  params,
  results: [result],
});
export const stringLength = builtin("length", [REF], I32);
export const pageText = { ...EMBEDDER_PAGE_TEXT, provenance: EMBEDDER_PAGE_TEXT, params: [REF], results: [REF] };
const mailbox = (module: Module) => ensureGlobal(module, B + MAILBOX, REF, { op: "ref.null.extern" });
export const store = (module: Module): Instr => ({ op: "global.set", index: mailbox(module) });
export const take = (module: Module): Instr[] => [
  { op: "global.get", index: mailbox(module) },
  { op: "ref.null.extern" },
  store(module),
];

/** The mailbox is private and is emptied before invoking host code. */
export function pageTransfer(module: Module, text: number): Instr[] {
  const operation = (value: number, then: Instr[]): Instr[] => [
    get(0),
    { op: "f64.const", value },
    { op: "f64.eq" },
    { op: "if", blockType: empty, then: [...then, { op: "f64.const", value: 0 }, { op: "return" }] },
  ];
  return [
    ...operation(WRITE_TEXT, [...take(module), call(text), { op: "drop" }]),
    ...operation(READ_TEXT, [{ op: "ref.null.extern" }, call(text), store(module)]),
  ];
}

/** Turn the bridge's numeric helper signatures into actual externref entries.
 * Keep the old JS driver able to read older modules with an exported mailbox. */
export function exposeStrings(module: Module, length: number): void {
  const slots = new Map<number, number>();
  for (const { name, desc } of module.exports)
    if (name.startsWith(JS_ARGUMENT) && desc.kind === "func")
      slots.set(Number(name.slice(JS_ARGUMENT.length)), desc.index);
  module.exports = module.exports.filter(({ name }) => !name.startsWith(JS_ARGUMENT));
  for (const entry of [...module.exports]) {
    if (entry.name.startsWith(JS_SCALAR)) {
      const key = entry.name.slice(JS_SCALAR.length);
      const split = key.indexOf("_");
      const params = Array.from(key.slice(0, split - 1));
      const result = key[split - 1];
      const body: Instr[] = [];
      let arg = 0;
      // Validate all text arguments before publishing the first one.
      for (let i = params.length - 1; i >= 0; i--)
        if (params[i] === "s") body.push(get(i), call(length), { op: "f64.convert_i32_u" });
      params.forEach((type, i) => {
        if (type === "s") body.push(get(i), store(module), call(slots.get(arg++)!));
      });
      params.forEach((type, i) => {
        if (type !== "s") body.push(get(i));
      });
      body.push(call(entry.desc.index));
      if (result === "s") body.push(...take(module));
      const signature = {
        params: params.map((t) => (t === "s" ? REF : F64)),
        results: result === "v" ? [] : [result === "s" ? REF : F64],
      };
      const name = key.slice(split + 1);
      entry.desc = { kind: "func", index: defineFunction(module, name + "_js", signature, { locals: [], body }) };
      module.exports.push({ name, desc: { ...entry.desc } });
      continue;
    }
    if (entry.desc.kind !== "func") continue;
    const input = entry.name === B + "text_receive";
    if (!input && entry.name !== B + "text_send") continue;
    const signature = input ? { params: [REF], results: [] } : { params: [F64], results: [REF] };
    const body: Instr[] = input
      ? [get(0), call(length), { op: "f64.convert_i32_u" }, get(0), store(module), call(entry.desc.index)]
      : [get(0), call(entry.desc.index), ...take(module)];
    const index = defineFunction(module, entry.name + "_js", signature, { locals: [], body });
    entry.desc = { kind: "func", index };
  }
}

// A linear string remains in the ordinary UTF-16 heap. Only the opted-in JS
// adapter needs a temporary packed array for the engine's bulk copy builtins.
const ptr = (index: number): Instr[] => [get(0), get(index), num(1), { op: "i32.shl" }, { op: "i32.add" }];
function copyUnits(i: number, array: number, typeIdx: number, toMemory: boolean): Instr[] {
  const slot = [get(array), get(i)];
  const at = { offset: JS_STRING.size, align: 1 };
  const body: Instr[] = toMemory
    ? [...ptr(i), ...slot, { op: "array.get_u", typeIdx }, { op: "i32.store16", ...at }]
    : [...slot, ...ptr(i), { op: "i32.load16_u", ...at }, { op: "array.set", typeIdx }];
  return counterLoopInstrs<Instr>({ i, bound: [get(2)], body });
}

// Neither copy can call user code. The buffer belongs to this instance and
// is never handed out. Do not retain more than 128 KiB after a large call.
function temporary(module: Module, typeIdx: number, slot: number): Instr[] {
  const index = ensureGlobal(module, B + "scratch", { kind: "ref_null", typeIdx }, { op: "ref.null", typeIdx });
  return [
    { op: "global.get", index },
    { op: "local.tee", index: slot },
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: I32 },
      then: [num(1)],
      else: [get(slot), { op: "array.len" }, get(2), { op: "i32.lt_u" }],
    },
    {
      op: "if",
      blockType: empty,
      then: [
        get(2),
        { op: "array.new_default", typeIdx },
        set(slot),
        get(2),
        num(65536),
        { op: "i32.le_u" },
        { op: "if", blockType: empty, then: [get(slot), { op: "global.set", index }] },
      ],
    },
  ];
}

function packedUnits(target: Module) {
  const typeIdx = target.types.reduce((n, t) => n + (t.kind === "rec" ? t.types.length : 1), 0);
  target.types.push({ kind: "array", name: "__js2b_units", element: { kind: "i16" }, mutable: true });
  return { kind: "ref_null", typeIdx } as const;
}

/** The native readers give one code unit at a time. Keep that loop inside
 * Wasm for JS hosts, including programs with only console output. */
export function outputStrings(module: Module, hosts: HostFunction[]) {
  const readers = [
    ["__stdout_char", B + "stdout_text"],
    ["__exn_render_char", B + "exception_text"],
  ] as const;
  if (!readers.some(([unit]) => module.exports.some((e) => e.name === unit))) return;
  let send = hosts.findIndex((h) => h.module === JS_STRING_MODULE && h.name === JS_STRING_COPIES.send);
  if (send < 0) send = hosts.push(builtin(JS_STRING_COPIES.send, [packedUnits(module), I32, I32], STRING)) - 1;
  const units = hosts[send]!.params[0]!;
  if (units.kind !== "ref" && units.kind !== "ref_null") throw new Error("Missing UTF-16 array");
  const { typeIdx } = units;
  // Importing the host functions renumbers the original readers.
  return () => {
    for (const [unit, name] of readers) {
      const reader = module.exports.find((e) => e.name === unit && e.desc.kind === "func");
      if (!reader) continue;
      const index = defineFunction(
        module,
        name,
        { params: [I32, I32], results: [REF] },
        {
          locals: [
            { name: "units", type: { kind: "ref_null", typeIdx } },
            { name: "i", type: I32 },
          ],
          body: [
            get(1),
            { op: "array.new_default", typeIdx },
            set(2),
            ...counterLoopInstrs<Instr>({
              i: 3,
              bound: [get(1)],
              body: [
                get(2),
                get(3),
                get(0),
                get(3),
                { op: "i32.add" },
                call(reader.desc.index),
                { op: "array.set", typeIdx },
              ],
            }),
            get(2),
            { op: "ref.as_non_null" },
            num(0),
            get(1),
            call(send),
          ],
        },
      );
      module.exports.push({ name, desc: { kind: "func", index } });
    }
  };
}

export function stringCopies(target?: Module) {
  let scratch: ReturnType<typeof packedUnits> | undefined;
  const array = (units: ValType): ValType =>
    units.kind === "i32" && target ? (scratch ??= packedUnits(target)) : units;
  const fillUnits = {
    hosts: ([units]: readonly ValType[]) => [builtin(JS_STRING_COPIES.fill, [REF, array(units!), I32], I32)],
    code: ([fill]: readonly number[], module: Module) => {
      if (!scratch)
        return { locals: [], body: [...take(module), get(0), num(0), call(fill!), { op: "drop" }] as Instr[] };
      const { typeIdx } = scratch;
      const body: Instr[] = [
        get(0),
        { op: "i32.load", align: 2, offset: JS_STRING.length },
        num(JS_STRING_LENGTH_MASK),
        { op: "i32.and" },
        set(2),
        ...temporary(module, typeIdx, 1),
        ...take(module),
        get(1),
        num(0),
        call(fill!),
        get(2),
        { op: "i32.ne" },
        { op: "if", blockType: empty, then: [{ op: "unreachable" }] },
        ...copyUnits(3, 1, typeIdx, true),
      ];
      return {
        locals: [
          { name: "units", type: scratch },
          { name: "length", type: I32 },
          { name: "index", type: I32 },
        ],
        body,
      };
    },
  };
  const sendUnits = {
    hosts: ([units]: readonly ValType[]) => [builtin(JS_STRING_COPIES.send, [array(units!), I32, I32], STRING)],
    code: ([send]: readonly number[], module: Module) => {
      if (!scratch) return { locals: [], body: [get(0), get(1), get(2), call(send!), store(module)] };
      const { typeIdx } = scratch;
      const body: Instr[] = [
        get(2),
        get(1),
        { op: "i32.sub" },
        set(2),
        ...temporary(module, typeIdx, 3),
        get(0),
        get(1),
        num(1),
        { op: "i32.shl" },
        { op: "i32.add" },
        set(0),
        num(0),
        set(1),
        ...copyUnits(1, 3, typeIdx, false),
        get(3),
        num(0),
        get(2),
        call(send!),
        store(module),
      ];
      return { locals: [{ name: "units", type: scratch }], body };
    },
  };
  return { fillUnits, sendUnits };
}
