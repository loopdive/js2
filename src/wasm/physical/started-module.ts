// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9024, #9059) What both backends need to run a module's start function while compiling: a limit on what it may cost,
// and a module that no longer has the code only the start needed.

import type { FuncHandle, Instr } from "../model/instructions.js";
import { rewriteChildren, walkChildren, walkInstructionDag } from "../model/instruction-walk.js";
import type { GlobalDef, WasmFunction } from "../model/module-records.js";
import type { LoweredInstr, NeutralInstr } from "../model/neutral-instructions.js";
import { canonicalTypes } from "./canonical-types.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { indexPhysicalTypes } from "./type-layout.js";
import { importCount, physicalFunctionIndex } from "./validate-module.js";

/** Instantiates a module: its exports and its size in bytes, or nothing when it does not start. */
export type StartModule = (
  module: PhysicalModuleStorage<LoweredInstr>,
) => { readonly exports: WebAssembly.Exports; readonly size: number } | undefined;

/** Simple instructions a start may take: a few tenths of a second, at most a few seconds. */
const MAX_STEPS = 3_200_000_000n;
/** What the engine does for a new object, which can stay in use, in instructions. */
const OBJECT_STEPS = 512;
/** What other instructions take that are much slower than the rest. */
const SLOW_STEPS: Partial<Record<LoweredInstr["op"], number>> = { "f64.div": 16, "f64.sqrt": 16 };
const THROW_STEPS = 2048n;
/** So much may a start that is done already add to a module: a third of its size, within these bounds. */
const ROOM = { least: 3 << 16, most: 1 << 20 };
export const roomIn = (size: number): number => Math.min(ROOM.most, Math.max(ROOM.least, size / 3));

/** Instructions whose operand on top is a number of elements or bytes, and the steps for that many. */
const COUNTED: readonly { readonly ops: ReadonlySet<LoweredInstr["op"]>; readonly steps: readonly Instr[] }[] = [
  // An element can take eight bytes that stay in use.
  {
    ops: new Set(["sequence.new", "sequence.new_default"]),
    steps: [{ op: "i64.const", value: 5n }, { op: "i64.shl" }],
  },
  { ops: new Set(["sequence.copy", "sequence.fill"]), steps: [] },
  { ops: new Set(["memory.copy", "memory.fill"]), steps: [{ op: "i64.const", value: 3n }, { op: "i64.shr_u" }] },
];

/** `module` with a limit on the steps it takes. */
export function withStepLimit(module: PhysicalModuleStorage<LoweredInstr>): PhysicalModuleStorage<LoweredInstr> {
  const left = module.globals.length;
  const spend = (steps: readonly Instr[]): Instr[] => [
    { op: "global.get", index: left },
    ...steps,
    { op: "i64.sub" },
    { op: "global.set", index: left },
    { op: "global.get", index: left },
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
  ];
  /** Pays for one run of `body` in advance. A loop in it pays for its own passes. */
  const payFor = (body: readonly LoweredInstr[]): Instr[] =>
    spend([{ op: "i64.const", value: BigInt(1 + stepsOf(body)) }]);
  const charges = COUNTED.map(
    ({ steps }): WasmFunction => ({
      name: "charge",
      typeIdx: indexPhysicalTypes(module.types).entries.length,
      locals: [],
      body: [
        ...spend([{ op: "local.get", index: 0 }, { op: "i64.extend_i32_u" }, ...steps]),
        { op: "local.get", index: 0 },
      ],
      exported: false,
    }),
  );
  const limited = (body: readonly LoweredInstr[]): LoweredInstr[] =>
    body.flatMap((instr): LoweredInstr[] => {
      const charge = COUNTED.findIndex(({ ops }) => ops.has(instr.op));
      if (charge >= 0) return [{ op: "call", funcIdx: module.functions.length + charge }, instr];
      // Paid where it happens: most code that can throw does not.
      if (instr.op === "throw") return [...spend([{ op: "i64.const", value: THROW_STEPS }]), instr];
      const inner = rewriteChildren(instr, limited);
      return [
        instr.op === "loop" && inner.op === "loop" ? { ...inner, body: [...payFor(instr.body), ...inner.body] } : inner,
      ];
    });
  const steps: GlobalDef = {
    name: "steps",
    type: { kind: "i64" },
    mutable: true,
    init: [{ op: "i64.const", value: MAX_STEPS }],
  };
  return {
    ...module,
    types: [...module.types, { kind: "func", params: [{ kind: "i32" }], results: [{ kind: "i32" }] }],
    functions: [
      ...module.functions.map((fn) => ({ ...fn, body: [...payFor(fn.body), ...limited(fn.body)] })),
      ...charges,
    ],
    globals: [...module.globals, steps],
  };
}

/**
 * `module`, whose start empties the arrays in the globals with these names when it is done: such an array only keeps what
 * the program can make again, and what a start leaves behind becomes part of the module.
 */
export function withEmptiedArray<M extends PhysicalModuleStorage<NeutralInstr>>(
  module: M,
  names: Readonly<Record<string, string>>,
): M {
  if (module.startFuncIdx === undefined) return module;
  const kept = new Set(Object.values(names));
  const empty = module.globals.flatMap(({ name, type }, position): NeutralInstr[] => {
    if (!kept.has(name)) return [];
    if (!("typeIdx" in type)) throw new Error(`${name} holds no array`);
    const { definition } = indexPhysicalTypes(module.types).entries[type.typeIdx]!;
    if (definition.kind !== "array" || definition.element.kind !== "ref_null")
      throw new Error(`${name} cannot be empty`);
    const array: NeutralInstr = { op: "global.get", index: importCount(module, "global") + position };
    return [
      array,
      { op: "i32.const", value: 0 },
      { op: "object.null", type: definition.element.typeIdx },
      array,
      { op: "sequence.length" },
      { op: "sequence.fill", type: type.typeIdx },
    ];
  });
  const start = physicalFunctionIndex(module, module.startFuncIdx) - importCount(module, "func");
  const functions = module.functions.map((fn, at) => (at === start ? { ...fn, body: [...fn.body, ...empty] } : fn));
  return { ...module, functions };
}

/** The steps of one run of a body, without those of its loops. */
function stepsOf(body: readonly LoweredInstr[]): number {
  let steps = body.length;
  for (const instr of body) {
    if (instr.op === "record.new" || instr.op === "sequence.new_fixed") steps += OBJECT_STEPS;
    steps += SLOW_STEPS[instr.op] ?? 0;
    if (instr.op !== "loop") walkChildren(instr, (children) => void (steps += stepsOf(children)));
  }
  return steps;
}

/** The code of a function that nothing can call any more. */
export const DROPPED: Pick<WasmFunction<{ readonly op: "unreachable" }>, "locals" | "body"> = {
  locals: [],
  body: [{ op: "unreachable" }],
};

/** Whether the function's code was taken because nothing calls it, such as once the start is done (`LiveCode`). */
export const isDropped = ({ body }: Pick<WasmFunction<{ readonly op: string }>, "body">): boolean =>
  body.length === 1 && body[0]!.op === "unreachable";

/** The functions that can still run, found from the ones that something outside the code names. */
export class LiveCode {
  readonly #module: PhysicalModuleStorage<LoweredInstr>;
  readonly #useGlobal: (index: number) => void;
  readonly #functions = new Set<number>();
  readonly #pending: number[] = [];
  /** By type index, a number that types share when Wasm takes one for the other. */
  readonly #types: readonly number[];
  /** The functions in tables, by the number of their type. */
  readonly #tables = new Map<number, FuncHandle[]>();
  #throws = false;

  /** `useGlobal` hears of the globals that this code names, each as often as it does. */
  constructor(module: PhysicalModuleStorage<LoweredInstr>, useGlobal: (index: number) => void = () => {}) {
    this.#module = module;
    this.#useGlobal = useGlobal;
    this.#types = module.elements.length ? canonicalTypes(module.types, new Map(), { id: 0 }) : [];
    for (const handle of module.elements.flatMap(({ funcIndices }) => funcIndices)) {
      const type = this.#types[module.functions[physicalFunctionIndex(module, handle)]!.typeIdx]!;
      this.#tables.set(type, [...(this.#tables.get(type) ?? []), handle]);
    }
  }

  /** Whether code that was looked at has a `throw`. */
  get throws(): boolean {
    return this.#throws;
  }

  reach(handle: FuncHandle): void {
    const index = physicalFunctionIndex(this.#module, handle);
    if (this.#functions.has(index)) return;
    this.#functions.add(index);
    this.#pending.push(index);
  }

  look(code: readonly LoweredInstr[]): void {
    walkInstructionDag(code, (instr) => {
      if (instr.op === "throw") this.#throws = true;
      if (instr.op === "call" || instr.op === "return_call" || instr.op === "ref.func") this.reach(instr.funcIdx);
      if (instr.op === "function.value") this.reach(instr.function);
      if (instr.op === "call_indirect" || instr.op === "return_call_indirect")
        for (const target of this.#tables.get(this.#types[instr.typeIdx]!) ?? []) this.reach(target);
      if (instr.op === "global.get" || instr.op === "global.set") this.#useGlobal(instr.index);
    });
  }

  /** Looks at the next function that was reached and not looked at. */
  next(): boolean {
    const index = this.#pending.pop();
    if (index === undefined) return false;
    this.look(this.#module.functions[index]!.body);
    return true;
  }

  /** A function that nothing can call any more keeps its index, but not its code. */
  withoutOthers(): WasmFunction<LoweredInstr>[] {
    return this.#module.functions.map((fn, index) => (this.#functions.has(index) ? fn : { ...fn, ...DROPPED }));
  }
}
