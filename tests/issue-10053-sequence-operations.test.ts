// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10053) The rows of the operations on strings and arrays, and what their readers make of them. */
import { expect, it } from "vitest";
import { ownEffectsOf } from "../src/ir/analysis/effects.js";
import { addressedMemory } from "../src/ir/analysis/memory-kinds.js";
import type { DescribedInstr } from "../src/ir/core/instruction-fields.js";
import type { ARRAY_OPERATIONS } from "../src/ir/core/operations/arrays.js";
import type { SEQUENCE_LOOPS } from "../src/ir/core/operations/sequence-loops.js";
import type { STRING_OPERATIONS } from "../src/ir/core/operations/strings.js";
import { describeRows, OF_KIND, problems, sample } from "./helpers/operation-rows.js";

const ALL_ADDRESSED = [...(addressedMemory() as ReadonlySet<string>)].join();

describeRows<keyof (typeof STRING_OPERATIONS & typeof ARRAY_OPERATIONS & typeof SEQUENCE_LOOPS)>("#10053", {
  "string.const": ["linear,porffor", "string"],
  "string.concat": ["carried,carried; linear,porffor", "-,-,string"],
  "string.repeat": ["read,read; throws; linear", "string,f64,string"],
  "string.eq": ["read,read; linear", "-,-,i32"],
  "string.len": ["read; linear,porffor", "-,f64"],
  "string.char_at": ["carried,read; linear,porffor", "-,i32,string"],
  "string.char_code_at": ["read,read; linear,porffor", "-,i32,f64"],
  "vec.len": ["read; reads vector length; linear,porffor", "-,-"],
  "vec.get": ["read,read; reads vector elements; linear,porffor", "-,i32,-"],
  "vec.set": ["write,read,stored; writes vector elements; linear,porffor", "-,i32,-,none"],
  "vec.set_length": ["write,read; writes vector length; linear,porffor", "-,i32,none"],
  "vec.new_fixed": ["stored; creates; linear,porffor", "-,-"],
  "buffer.value": ["", "-"],
  "buffer.get": ["read; reads buffer 1", "i32,-"],
  "buffer.set": ["read,read; writes buffer 1", "i32,-,none"],
  "buffer.fill": ["read,read,read; writes buffer 1", "i32,-,i32,none"],
  "buffer.copy": ["read,read,read; reads buffer 2; writes buffer 1", "i32,i32,i32,none"],
  "buffer.matches": ["read,read; reads buffer 1", "i32,i32,-"],
  "memory.load": ["read; reads addressed i32.store; linear", "i32,-"],
  "memory.store": ["read,read; writes addressed i32.store; linear", "i32,-,none"],
  "memory.bulk": [`read,read,read; reads ${ALL_ADDRESSED}; writes ${ALL_ADDRESSED}; linear`, "i32,i32,i32,none"],
  "memory.grow": [`read; reads ${ALL_ADDRESSED}; writes ${ALL_ADDRESSED}; linear`, "i32,i32"],
  "forof.vec": ["read; reads vector length,vector elements; slots 5", "-,none"],
  "forof.string": ["opaque; reads any; slots 4", "-,none"],
});

it("#10053 copies read addressed memory, fills do not", () => {
  const fill = { ...sample("memory.bulk", null), operation: "fill" } as DescribedInstr;
  expect(ownEffectsOf(fill).reads).toEqual(new Set());
});

it("#10053 a repetition has a result with a type", () => {
  const untyped = { ...sample("string.repeat", OF_KIND.string!), resultType: null } as DescribedInstr;
  expect(problems(untyped, [])).toEqual(["string.repeat resultType must be string, got none"]);
});

it("#10053 finds a slot that the function lacks", () => {
  const loop = { ...sample("forof.string", null), strSlot: 1 } as DescribedInstr;
  expect(problems(loop, [])).toEqual(["forof.string strSlot 1 out of bounds (function has 1 slots)"]);
});
