// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10742) A global that nothing writes any more once the start has run is its value: code does not read it, and what
// looks for the objects in use does not ask it. Programs in JavaScript: `helpers/evaluated-startup.ts`.
import { describe, expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr as Op } from "../src/wasm/model/neutral-instructions.js";
import {
  constant,
  I32,
  INPUT,
  inLinearMemory,
  instantiate,
  neutralModule,
  nullable,
  runsNow,
} from "./helpers/neutral-programs.js";

const [BOX, ENTRY, START] = [0, 1, 2];
const [KEPT, CHANGING, SHOWN, COUNT] = [0, 1, 2, 3];
const NAMES = ["kept", "changing", "shown", "count"];

const read = (index: number): Op => ({ op: "global.get", index });
const write = (index: number, ...value: Op[]): Op[] => [...value, { op: "global.set", index }];
const box = (...value: Op[]): Op[] => [...value, { op: "record.new", type: BOX }];
const inBox = (index: number): Op[] => [read(index), { op: "record.get", type: BOX, field: 0 }];
const add: Op = { op: "i32.add" };

/** Four globals begin empty, and the start fills them. Then `sum` reads them all, and `change` writes one. */
function program(run = runsNow) {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", name: "box", superTypeIdx: -1, fields: [{ name: "value", type: I32, mutable: true }] },
    { kind: "func", params: [I32], results: [I32] },
    { kind: "func", params: [], results: [] },
  );
  const empty = (type: ValType): Op[] => [type === I32 ? constant(0) : { op: "object.null", type: BOX }];
  const types = [nullable(BOX), nullable(BOX), I32, I32];
  mod.globals.push(...types.map((type, index) => ({ name: NAMES[index]!, type, mutable: true, init: empty(type) })));
  const define = (name: string, typeIdx: number, body: Op[]) =>
    mod.functions.push({ name, typeIdx, exported: false, locals: [], body }) - 1;
  const sum = define("sum", ENTRY, [...inBox(KEPT), ...inBox(CHANGING), add, read(SHOWN), add, read(COUNT), add]);
  const change = define("change", ENTRY, [...write(CHANGING, ...box(INPUT)), ...inBox(CHANGING)]);
  mod.exports.push(
    { name: "sum", desc: { kind: "func", index: sum } },
    { name: "change", desc: { kind: "func", index: change } },
    { name: "shown", desc: { kind: "global", index: SHOWN } },
  );
  mod.startFuncIdx = define("start", START, [
    ...write(KEPT, ...box(constant(1))),
    ...write(CHANGING, ...box(constant(20))),
    ...write(SHOWN, constant(300)),
    ...write(COUNT, constant(4000)),
  ]);
  return inLinearMemory(mod, run);
}

/** The globals of the program that the functions with these names read or write. */
function named({ functions, globals }: ReturnType<typeof program>, isAsked: (name: string) => boolean): string[] {
  const found = new Set<string>();
  for (const { name, body } of functions)
    if (isAsked(name))
      walkInstructions(body, (instr) => {
        if (instr.op === "global.get" || instr.op === "global.set") found.add(globals[instr.index]!.name);
      });
  return NAMES.filter((name) => found.has(name));
}

describe("#10742 globals after the start", () => {
  it("are constants unless the program or the host writes them", () => {
    const lowered = program();
    expect(named(lowered, (name) => name === "sum")).toEqual(["changing", "shown"]);
    const { sum, change, shown } = instantiate(emitBinary(lowered)) as unknown as {
      sum(input: number): number;
      change(input: number): number;
      shown: WebAssembly.Global;
    };
    expect(sum(0)).toBe(4321);
    expect(change(50)).toBe(50);
    shown.value = 600;
    expect(sum(0)).toBe(4651);
  });
  it("are looked at for objects only if they can change", () => {
    const visits = (name: string) => name.startsWith("__");
    expect(named(program(), visits)).toEqual(["changing"]);
    expect(
      named(
        program(() => undefined),
        visits,
      ),
    ).toEqual(["kept", "changing"]);
  });
  it("are read when the start stays at run time", () => {
    const lowered = program(() => undefined);
    expect(named(lowered, (name) => name === "sum")).toEqual(NAMES);
    expect(instantiate(emitBinary(lowered)).sum!(0)).toBe(4321);
  });
});
