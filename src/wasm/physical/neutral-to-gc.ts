// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8379) The WasmGC form of a neutral body: each object operation is one GC instruction, in place.

import type { Instr } from "../model/instructions.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";

/** The heap type of any object. */
const ANY_HEAP_TYPE = -18;

/** A body without neutral operations is returned as it is, not copied. */
export function neutralToGc(body: readonly (Instr | NeutralInstr)[]): Instr[] {
  const resolved = body.map(instruction);
  return resolved.every((instr, index) => instr === body[index]) ? (body as Instr[]) : resolved;
}

function instruction(instr: Instr | NeutralInstr): Instr {
  switch (instr.op) {
    case "block":
    case "loop":
    case "try_table": {
      const body = neutralToGc(instr.body);
      return body === instr.body ? (instr as Instr) : { ...instr, body };
    }
    case "if": {
      const { then, else: otherwise, ...rest } = instr;
      const arms = { then: neutralToGc(then), ...(otherwise && { else: neutralToGc(otherwise) }) };
      return arms.then === then && arms.else === otherwise ? (instr as Instr) : { ...rest, ...arms };
    }
    case "record.new":
      return { op: "struct.new", typeIdx: instr.type };
    case "record.get":
      return { op: "struct.get", typeIdx: instr.type, fieldIdx: instr.field };
    case "record.set":
      return { op: "struct.set", typeIdx: instr.type, fieldIdx: instr.field };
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
    case "sequence.length":
      return { op: "array.len" };
    case "sequence.copy":
      return { op: "array.copy", dstTypeIdx: instr.to, srcTypeIdx: instr.from };
    case "object.null":
      return { op: "ref.null", typeIdx: instr.type ?? ANY_HEAP_TYPE };
    case "object.is_null":
      return { op: "ref.is_null" };
    case "object.non_null":
      return { op: "ref.as_non_null" };
    case "object.same":
      return { op: "ref.eq" };
    case "object.is":
      return { op: "ref.test", typeIdx: instr.type };
    case "object.as":
      return { op: "ref.cast", typeIdx: instr.type };
    case "value.to_object":
      return { op: "any.convert_extern" };
    case "value.from_object":
      return { op: "extern.convert_any" };
    default:
      return instr;
  }
}
