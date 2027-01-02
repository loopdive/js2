// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9024, #9059) What both backends need to run a module's start function while compiling: a limit on what it may cost,
// and a module that no longer has the code only the start needed.

import { listUnder } from "../../shared/contracts/list-under.js";
import type { FuncHandle, Instr } from "../model/instructions.js";
import type { GlobalDef, WasmFunction } from "../model/module-records.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import { canonicalTypes } from "./canonical-types.js";
import { opNumber } from "./operation-numbers.js";
import { type PackedCode, type PackedFunction, packFunction, type PackedStorage } from "./packed-code.js";
import { indexPhysicalTypes } from "./type-layout.js";
import { importCount, physicalFunctionIndex } from "./validate-module.js";

/** The exports of an instance, and the size of its module in bytes. */
export interface StartedModule {
  readonly exports: WebAssembly.Exports;
  readonly size: number;
}
/** What a start may cost while compiling. */
export interface StartLimits {
  /** Simple instructions that it may take. */
  readonly steps: bigint;
  /** The bytes that it may add to a module of so many. */
  readonly room: (size: number) => number;
}
/** How a module is started. */
export interface ModuleStart extends StartLimits {
  /** Instantiates a module. Answers nothing when it does not start. */
  readonly run: (module: PackedStorage) => StartedModule | undefined;
  /** (#10749) `module` with the start to run, where that is not its own. */
  readonly entered?: <M extends PackedStorage>(module: M) => M;
}

/** A few tenths of a second, at most a few seconds, and a third of the module's size, within bounds. */
export const USUAL_START: StartLimits = {
  steps: 3_200_000_000n,
  room: (size) => Math.min(1 << 20, Math.max(3 << 16, size / 3)),
};
/** (#10738) For a program that asks for it: some minutes, so that one without an end still compiles, and any size. */
export const WHOLE_START: StartLimits = { steps: 1000n * USUAL_START.steps, room: () => Number.POSITIVE_INFINITY };

/** What the engine does for a new object, which can stay in use, in instructions. */
const OBJECT_STEPS = 512;
/** What instructions take that are much slower than the rest. */
const SLOW_STEPS: ReadonlyMap<number, number> = new Map([
  [opNumber("struct.new"), OBJECT_STEPS],
  [opNumber("array.new_fixed"), OBJECT_STEPS],
  [opNumber("f64.div"), 16],
  [opNumber("f64.sqrt"), 16],
]);
const THROW_STEPS = 2048n;

/** Instructions whose operand on top is a number of elements or bytes, and the steps for that many. */
const COUNTED: readonly { readonly ops: ReadonlySet<number>; readonly steps: readonly Instr[] }[] = [
  // An element can take eight bytes that stay in use.
  {
    ops: new Set([opNumber("array.new"), opNumber("array.new_default")]),
    steps: [{ op: "i64.const", value: 5n }, { op: "i64.shl" }],
  },
  { ops: new Set([opNumber("array.copy"), opNumber("array.fill")]), steps: [] },
  {
    ops: new Set([opNumber("memory.copy"), opNumber("memory.fill")]),
    steps: [{ op: "i64.const", value: 3n }, { op: "i64.shr_u" }],
  },
];
const STOP: Instr = { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] };

/** `module` with a limit on the steps it takes, and with code of its own. */
export function withStepLimit(module: PackedStorage, { steps: most }: StartLimits): PackedStorage {
  const left = module.globals.length;
  const spend = (steps: readonly Instr[]): Instr[] => [
    { op: "global.get", index: left },
    ...steps,
    { op: "i64.sub" },
    { op: "global.set", index: left },
    { op: "global.get", index: left },
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" },
    STOP,
  ];
  const code = module.code.copy();
  const steps = stepsOf(code);
  /** The lists that pay for one run in advance: bodies, and those of loops, which pay for each pass. */
  const paying = new Set(module.functions.map(({ list }) => list));
  for (let list = 0; list < code.lists; list++)
    for (let row = code.start(list); row < code.end(list); row++) {
      const kept = code.kept(row);
      if (kept?.instr.op === "loop") paying.add(kept.nested[0]!);
    }
  for (let list = 0; list < steps.length; list++)
    code.replaceRows(list, (row) => {
      // Paid where it happens: most code that can throw does not.
      if (code.op[row] === THROW) return [...spend([{ op: "i64.const", value: THROW_STEPS }]), code.instruction(row)];
      const charge = COUNTED.findIndex(({ ops }) => ops.has(code.op[row]!));
      return charge < 0
        ? undefined
        : [{ op: "call", funcIdx: module.functions.length + charge }, code.instruction(row)];
    });
  for (const list of paying) code.extend(list, spend([{ op: "i64.const", value: BigInt(1 + steps[list]!) }]));
  const typeIdx = indexPhysicalTypes(module.types).entries.length;
  const charges = COUNTED.map(({ steps }): PackedFunction => {
    const body: Instr[] = [
      ...spend([{ op: "local.get", index: 0 }, { op: "i64.extend_i32_u" }, ...steps]),
      { op: "local.get", index: 0 },
    ];
    return packFunction(code, { name: "charge", typeIdx, locals: [], body, exported: false });
  });
  const global: GlobalDef = {
    name: "steps",
    type: { kind: "i64" },
    mutable: true,
    init: [{ op: "i64.const", value: most }],
  };
  return {
    ...module,
    code,
    types: [...module.types, { kind: "func", params: [{ kind: "i32" }], results: [{ kind: "i32" }] }],
    functions: [...module.functions, ...charges],
    globals: [...module.globals, global],
  };
}

/**
 * `module`, whose start empties the arrays in the globals with these names when it is done: such an array only keeps what
 * the program can make again, and what a start leaves behind becomes part of the module.
 */
export function withEmptiedArray<M extends PackedStorage>(module: M, names: Readonly<Record<string, string>>): M {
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
  // Another function can hold the same list.
  const list = module.code.copyOf(module.functions[start]!.list);
  module.code.extend(list, [], empty);
  return { ...module, functions: module.functions.map((fn, at) => (at === start ? { ...fn, list } : fn)) };
}

/** Per list, the steps of one run of it, without those of its loops. */
function stepsOf(code: PackedCode): readonly number[] {
  const steps: number[] = [];
  const stepsIn = (list: number): number => {
    if (steps[list] !== undefined) return steps[list];
    let sum = code.end(list) - code.start(list);
    for (let row = code.start(list); row < code.end(list); row++) {
      sum += SLOW_STEPS.get(code.op[row]!) ?? 0;
      const kept = code.kept(row);
      if (kept && kept.instr.op !== "loop") for (const inner of kept.nested) sum += stepsIn(inner);
    }
    return (steps[list] = sum);
  };
  for (let list = 0; list < code.lists; list++) stepsIn(list);
  return steps;
}

/** Whether the function's code was taken because nothing calls it, such as once the start is done (`LiveCode`). */
export const isDropped = ({ body }: Pick<WasmFunction<{ readonly op: string }>, "body">): boolean =>
  body.length === 1 && body[0]!.op === "unreachable";

const [CALL, RETURN_CALL, FUNCTION, THROW] = [
  opNumber("call"),
  opNumber("return_call"),
  opNumber("ref.func"),
  opNumber("throw"),
];
const INDIRECT = [opNumber("call_indirect"), opNumber("return_call_indirect")];
const [GLOBAL_GET, GLOBAL_SET] = [opNumber("global.get"), opNumber("global.set")];
const [I32_CONST, I64_CONST] = [opNumber("i32.const"), opNumber("i64.const")];

/** Hears what else code names, each as often as it does. */
export interface NamedByCode {
  /** `by`: the index of the function, unless the code was only given to `look`. */
  global?(index: number, by: number | undefined, isWritten: boolean): void;
  /** An `i32.const` or an `i64.const`. */
  integer?(value: number | bigint): void;
  /** Any instruction, by its row. */
  instruction?(row: number): void;
}

/** The functions that can still run, found from the ones that something outside the code names. */
export class LiveCode {
  readonly #module: PackedStorage;
  readonly #named: NamedByCode;
  readonly #functions = new Set<number>();
  readonly #pending: number[] = [];
  /** By type index, a number that types share when Wasm takes one for the other. */
  readonly #types: readonly number[];
  /** The functions in tables, by the number of their type. */
  readonly #tables = new Map<number, FuncHandle[]>();
  readonly #written = new Set<number>();
  #throws = false;

  /** `named` hears of what this code names. */
  constructor(module: PackedStorage, named: NamedByCode) {
    this.#module = module;
    this.#named = named;
    this.#types = module.elements.length ? canonicalTypes(module.types, new Map(), { id: 0 }) : [];
    for (const handle of module.elements.flatMap(({ funcIndices }) => funcIndices)) {
      const type = this.#types[module.functions[physicalFunctionIndex(module, handle)]!.typeIdx]!;
      listUnder(this.#tables, type, handle);
    }
  }

  /** Whether code that was looked at has a `throw`. */
  get throws(): boolean {
    return this.#throws;
  }

  /** The globals that code that was looked at writes. */
  get written(): ReadonlySet<number> {
    return this.#written;
  }

  reach(handle: FuncHandle): void {
    const index = physicalFunctionIndex(this.#module, handle);
    if (this.#functions.has(index)) return;
    this.#functions.add(index);
    this.#pending.push(index);
  }

  /** Looks at the code of a list, that of the function `by`. */
  look(list: number, by?: number): void {
    const { code } = this.#module;
    code.walk(list, (row) => {
      this.#named.instruction?.(row);
      const op = code.op[row]!;
      if (op === THROW) this.#throws = true;
      else if (op === CALL || op === RETURN_CALL || op === FUNCTION) this.reach(code.word(row, 0));
      else if (op === GLOBAL_GET || op === GLOBAL_SET) {
        const operand = code.word(row, 0);
        const isWritten = op === GLOBAL_SET;
        if (isWritten) this.#written.add(operand);
        this.#named.global?.(operand, by, isWritten);
      } else if (op === I32_CONST || op === I64_CONST) this.#named.integer?.(code.operand(row, 0));
      else if (INDIRECT.includes(op))
        for (const target of this.#tables.get(this.#types[code.word(row, 0)]!) ?? []) this.reach(target);
    });
  }

  /** Looks at the next function that was reached and not looked at. */
  next(): boolean {
    const index = this.#pending.pop();
    if (index === undefined) return false;
    this.look(this.#module.functions[index]!.list, index);
    return true;
  }

  /** A function that nothing can call any more keeps its index, but not its code. */
  withoutOthers(): PackedFunction[] {
    const { code, functions } = this.#module;
    const list = code.pack([{ op: "unreachable" }]);
    return functions.map((fn, index) => (this.#functions.has(index) ? fn : { ...fn, locals: [], list }));
  }
}
