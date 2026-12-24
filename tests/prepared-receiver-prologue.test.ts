// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { receiverPrologue } from "../src/backend/wasmgc/program/receiver-helper-sites.js";
import type { ValType } from "../src/ir/types.js";
import { localGet, localSet } from "../src/runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const slots = {
  receiver: 0,
  createWithPrototype: 0,
  findOwn: 0,
  state: 0,
  initialize: 0,
  object: 0,
  propMap: 0,
  propEntry: 0,
  hashedString: 0,
  insert: 0,
  grow: 0,
  initializers: [],
};

function matcher(params: ValType[], results: ValType[] = [anyref]) {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params, results });
  const helper = { name: "receiver", typeIdx: 0, locals: [], body: [], exported: false };
  mod.functions.push(helper, { ...helper });
  const match = receiverPrologue(mod, slots);
  return (body: NeutralInstr[]) => match?.({ ...helper, body });
}

it("matches the registered receiver ABI and reports the first safe insertion point", () => {
  const implicit = matcher([]);
  const explicit = matcher([anyref]);
  const load = [call(0), localSet(3)];
  const normalize = [localGet(0), ...load];
  expect(implicit(load)).toEqual({ index: 3, end: 2, sloppy: false });
  expect(explicit(normalize)).toEqual({ index: 3, end: 3, sloppy: false });
  expect(implicit(normalize)).toBeUndefined();
  expect(explicit(load)).toBeUndefined();
});

it("rejects a same-name lookalike and incompatible receiver signatures", () => {
  expect(matcher([])([call(1), localSet(3)])).toBeUndefined();
  expect(matcher([], [i32])([call(0), localSet(3)])).toBeUndefined();
  expect(matcher([i32])([localGet(0), call(0), localSet(3)])).toBeUndefined();
  expect(matcher([anyref, anyref])([localGet(0), localGet(1), call(0), localSet(3)])).toBeUndefined();
});
