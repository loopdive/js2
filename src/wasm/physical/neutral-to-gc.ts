// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8379) The WasmGC form of a neutral body: each object operation is one GC instruction, in place.

import type { Instr } from "../model/instructions.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type LoweredInstr } from "../model/neutral-instructions.js";

/** A body without neutral operations is returned as it is, not copied. */
export function neutralToGc(body: readonly LoweredInstr[]): Instr[] {
  const resolved = body.map(instruction);
  return resolved.every((instr, index) => instr === body[index]) ? (body as Instr[]) : resolved;
}

function instruction(instr: LoweredInstr): Instr {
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
    case "sequence.length":
      return { op: "array.len" };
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
    case "object.same":
      return { op: "ref.eq" };
    case "object.is":
      return { op: "ref.test", typeIdx: instr.type };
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
    default:
      return instr;
  }
}
