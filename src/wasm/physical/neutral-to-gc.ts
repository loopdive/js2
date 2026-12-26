// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8379) The WasmGC form of a neutral body: each object operation is one GC instruction, in place. A scan is its
// definition: no GC instruction reads several elements of an array.

import { atPosition, type Instr, SOURCE_POS } from "../model/instructions.js";
import {
  ANY_OBJECT,
  COMPARABLE_OBJECT,
  type LoweredInstr,
  type NeutralInstr,
  type SequenceScan,
} from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import type { WithBodies } from "./neutral-program.js";
import { rareArmApart } from "./rare-arms.js";

/** What one conversion has written. A list or an instruction that a body uses twice stays one object in its GC form. */
interface Written {
  readonly lists: Map<readonly LoweredInstr[], Instr[]>;
  readonly instructions: Map<LoweredInstr, Instr>;
}

/** A body without neutral operations is returned as it is, not copied. */
export const neutralToGc = (body: readonly LoweredInstr[]): Instr[] =>
  list(body, { lists: new Map(), instructions: new Map() });

/** (#8446) The WasmGC form of a program: what the program passes return goes through here once. */
export const gcProgram = <M extends PhysicalModuleStorage<NeutralInstr>>(program: M): WithBodies<M, Instr> => ({
  ...program,
  functions: program.functions.map((fn) => ({ ...fn, body: neutralToGc(fn.body) })),
  globals: program.globals.map((global) => ({ ...global, init: neutralToGc(global.init) })),
  elements: program.elements.map((element) => ({ ...element, offset: neutralToGc(element.offset) })),
});

/** GC instructions that GC code hands into a neutral body. They pass `neutralToGc` as they are. */
export const gcFragment = (code: readonly Instr[]): NeutralInstr[] => code as NeutralInstr[];

const isWrittenBack = (read: Instr | undefined, write: Instr | undefined): boolean =>
  read?.op === "local.get" && write?.op === "local.set" && read.index === write.index;

function list(body: readonly LoweredInstr[], written: Written): Instr[] {
  const known = written.lists.get(body);
  if (known) return known;
  const instructions: Instr[] = [];
  for (const instr of body) {
    if (instr.op === "sequence.scan") {
      const definition = list(instr.body, written);
      let kept = 0;
      // An operand may come from the variable the definition keeps it in.
      while (isWrittenBack(instructions.at(-1), definition[kept])) {
        instructions.pop();
        kept++;
      }
      instructions.push(...definition.slice(kept).map((step) => atPosition(step, instr[SOURCE_POS])));
      continue;
    }
    const gc = written.instructions.get(instr) ?? atPosition(instruction(instr, written), instr[SOURCE_POS]);
    written.instructions.set(instr, gc);
    instructions.push(gc);
  }
  const result = instructions.every((instr, index) => instr === body[index]) ? (body as Instr[]) : instructions;
  written.lists.set(body, result);
  return result;
}

function instruction(instr: Exclude<LoweredInstr, SequenceScan>, written: Written): Instr {
  switch (instr.op) {
    case "block":
    case "loop":
    case "try_table": {
      const body = list(instr.body, written);
      const last = body.at(-1);
      if (instr.op === "block" && last?.op === "if" && last.rare)
        return { ...instr, body: rareArmApart(body.slice(0, -1), last) };
      return body === instr.body ? (instr as Instr) : { ...instr, body };
    }
    case "if": {
      const { then, else: otherwise, ...rest } = instr;
      const arms = { then: list(then, written), ...(otherwise && { else: list(otherwise, written) }) };
      return arms.then === then && arms.else === otherwise ? (instr as Instr) : { ...rest, ...arms };
    }
    case "record.new":
      return {
        op: "struct.new",
        typeIdx: instr.type,
        ...(instr.sourceClosure && { sourceClosure: instr.sourceClosure }),
      };
    case "record.get":
      return { op: "struct.get", typeIdx: instr.type, fieldIdx: instr.field };
    case "record.set":
      return { op: "struct.set", typeIdx: instr.type, fieldIdx: instr.field };
    case "sequence.new":
      return { op: "array.new", typeIdx: instr.type };
    case "sequence.new_default":
      return { op: "array.new_default", typeIdx: instr.type };
    case "sequence.new_fixed":
      return { op: "array.new_fixed", typeIdx: instr.type, length: instr.length };
    case "sequence.get":
      return { op: "array.get", typeIdx: instr.type };
    case "sequence.get_unsigned":
      return { op: "array.get_u", typeIdx: instr.type };
    case "sequence.set":
      return { op: "array.set", typeIdx: instr.type };
    case "sequence.get_lanes":
    case "sequence.set_lanes":
      throw new Error(`WasmGC has no ${instr.op}`);
    case "sequence.length":
      return { op: "array.len" };
    case "sequence.matches":
      throw new Error("wasmgc backend: no vector holds elements of an array");
    case "sequence.copy":
      return { op: "array.copy", dstTypeIdx: instr.to, srcTypeIdx: instr.from };
    case "sequence.fill":
      return { op: "array.fill", typeIdx: instr.type };
    case "object.null":
      if (instr.type === COMPARABLE_OBJECT) return { op: "ref.null.eq" };
      return { op: "ref.null", typeIdx: instr.type ?? ANY_OBJECT };
    case "object.is_null":
      return { op: "ref.is_null" };
    case "object.non_null":
      return { op: "ref.as_non_null" };
    case "object.temporary":
      throw new Error("wasmgc backend: the engine manages the memory");
    case "object.same":
      return { op: "ref.eq" };
    case "object.is":
      return instr.nullable ? { op: "ref.test_null.eq" } : { op: "ref.test", typeIdx: instr.type };
    case "object.as":
      return { op: instr.nullable ? "ref.cast_null" : "ref.cast", typeIdx: instr.type };
    case "value.null":
      return { op: "ref.null.extern" };
    case "value.to_object":
      return { op: "any.convert_extern" };
    case "value.from_object":
      return { op: "extern.convert_any" };
    case "integer.box":
      return { op: "ref.i31" };
    case "integer.unbox":
      return { op: "i31.get_s" };
    case "function.null":
      return { op: "ref.null.func" };
    case "function.value":
      return { op: "ref.func", funcIdx: instr.function };
    case "function.call":
      return { op: "call_ref", typeIdx: instr.type };
    case "function.tail_call":
      return { op: "return_call_ref", typeIdx: instr.type };
    default:
      return instr;
  }
}
