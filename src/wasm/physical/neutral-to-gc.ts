// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8379) The WasmGC form of a neutral body: each object operation is one GC instruction, in place. A scan is its
// definition: no GC instruction reads several elements of an array.

import { atPosition, type FieldOf, type Instr, type InstrOf, SOURCE_POS } from "../model/instructions.js";
import {
  ANY_OBJECT,
  COMPARABLE_OBJECT,
  type LoweredInstr,
  type NeutralInstr,
  type ObjectOperation,
} from "../model/neutral-instructions.js";
import { keptList, nests, rewriteChildren } from "../model/instruction-walk.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import type { WithBodies } from "./neutral-program.js";
import { rareArmApart } from "./rare-arms.js";

/** Object operations whose GC form depends on their fields, or that have none. */
type VariedOp =
  | "sequence.scan"
  | "sequence.matches"
  | "sequence.get_lanes"
  | "sequence.set_lanes"
  | "object.null"
  | "object.is"
  | "object.as"
  | "object.temporary";
type FormedOp = Exclude<ObjectOperation["op"], VariedOp>;
/** A GC operation, and which field of the object operation each of its fields is. */
type GcForm<Op extends FormedOp> = {
  [Gc in Instr["op"]]: {
    readonly op: Gc;
    readonly fields: { readonly [Name in FieldOf<Gc>]: FieldOf<Op, InstrOf<Op, ObjectOperation>> };
  };
}[Instr["op"]];

const OF_TYPE = { typeIdx: "type" } as const;
const OF_FIELD = { typeIdx: "type", fieldIdx: "field" } as const;

const FORMS = {
  "record.new": { op: "struct.new", fields: OF_TYPE },
  "record.get": { op: "struct.get", fields: OF_FIELD },
  "record.set": { op: "struct.set", fields: OF_FIELD },
  "sequence.new": { op: "array.new", fields: OF_TYPE },
  "sequence.new_default": { op: "array.new_default", fields: OF_TYPE },
  "sequence.new_fixed": { op: "array.new_fixed", fields: { typeIdx: "type", length: "length" } },
  "sequence.get": { op: "array.get", fields: OF_TYPE },
  "sequence.get_unsigned": { op: "array.get_u", fields: OF_TYPE },
  "sequence.set": { op: "array.set", fields: OF_TYPE },
  "sequence.length": { op: "array.len", fields: {} },
  "sequence.copy": { op: "array.copy", fields: { dstTypeIdx: "to", srcTypeIdx: "from" } },
  "sequence.fill": { op: "array.fill", fields: OF_TYPE },
  "object.is_null": { op: "ref.is_null", fields: {} },
  "object.non_null": { op: "ref.as_non_null", fields: {} },
  "object.same": { op: "ref.eq", fields: {} },
  "value.null": { op: "ref.null.extern", fields: {} },
  "value.to_object": { op: "any.convert_extern", fields: {} },
  "value.from_object": { op: "extern.convert_any", fields: {} },
  "integer.box": { op: "ref.i31", fields: {} },
  "integer.unbox": { op: "i31.get_s", fields: {} },
  "function.null": { op: "ref.null.func", fields: {} },
  "function.value": { op: "ref.func", fields: { funcIdx: "function" } },
  "function.call": { op: "call_ref", fields: OF_TYPE },
  "function.tail_call": { op: "return_call_ref", fields: OF_TYPE },
} satisfies { readonly [Op in FormedOp]: GcForm<Op> };
/** The object operations that are one GC operation each, whatever they name. */
export const GC_FORMS: ReadonlyMap<string, { readonly op: string; readonly fields: Readonly<Record<string, string>> }> =
  new Map(Object.entries(FORMS));

/** What one conversion has written. A list or an instruction that a body uses twice stays one object. */
interface Written {
  readonly lists: Map<readonly LoweredInstr[], LoweredInstr[]>;
  readonly instructions: Map<LoweredInstr, LoweredInstr>;
}
const nothingWritten = (): Written => ({ lists: new Map(), instructions: new Map() });

/** A body without neutral operations is returned as it is, not copied. */
export const neutralToGc = (body: readonly LoweredInstr[]): Instr[] =>
  inGcForm(writtenOut(body, nothingWritten()), nothingWritten());

/** (#8446) `program` with each of its bodies rewritten. */
const withBodies = <M extends PhysicalModuleStorage<LoweredInstr>, I>(
  program: M,
  rewrite: (body: readonly LoweredInstr[], written: Written) => I[],
): WithBodies<M, I> => ({
  ...program,
  functions: program.functions.map((fn) => ({ ...fn, body: rewrite(fn.body, nothingWritten()) })),
  globals: program.globals.map((global) => ({ ...global, init: rewrite(global.init, nothingWritten()) })),
  elements: program.elements.map((element) => ({ ...element, offset: rewrite(element.offset, nothingWritten()) })),
});

/**
 * (#9986) The program as `emitBinary` takes it: scans and rare arms are written out for WasmGC, once. The other object
 * operations stay, because the encoder knows their GC form, and so does every list without a scan or a rare arm.
 */
export const encodableProgram = <M extends PhysicalModuleStorage<LoweredInstr>>(program: M) =>
  withBodies(program, writtenOut);

/** An encodable program in GC instructions alone, for what reads or renumbers those. A scan in it throws. */
export const gcProgram = <M extends PhysicalModuleStorage<LoweredInstr>>(program: M) => withBodies(program, inGcForm);

/** GC instructions that GC code hands into a neutral body. They pass `neutralToGc` as they are. */
export const gcFragment = (code: readonly Instr[]): NeutralInstr[] => code as NeutralInstr[];

const isWrittenBack = (read: LoweredInstr | undefined, write: LoweredInstr | undefined): boolean =>
  read?.op === "local.get" && write?.op === "local.set" && read.index === write.index;

function writtenOut(body: readonly LoweredInstr[], written: Written): LoweredInstr[] {
  const known = written.lists.get(body);
  if (known) return known;
  const instructions: LoweredInstr[] = [];
  for (const instr of body) {
    if (!nests(instr)) {
      instructions.push(instr);
      continue;
    }
    if (instr.op === "sequence.scan") {
      const definition = writtenOut(instr.body, written);
      let kept = 0;
      // An operand may come from the variable the definition keeps it in.
      while (isWrittenBack(instructions.at(-1), definition[kept])) {
        instructions.pop();
        kept++;
      }
      instructions.push(...definition.slice(kept).map((step) => atPosition(step, instr[SOURCE_POS])));
      continue;
    }
    const next = written.instructions.get(instr) ?? withArmsApart(instr, written);
    if (next !== instr) written.instructions.set(instr, next);
    instructions.push(next);
  }
  const result = keptList(body as LoweredInstr[], instructions);
  written.lists.set(body, result);
  return result;
}

function withArmsApart(instr: LoweredInstr, written: Written): LoweredInstr {
  const next = rewriteChildren(instr, (body) => writtenOut(body, written));
  if (next.op !== "block") return next;
  const last = next.body.at(-1);
  return last?.op === "if" && last.rare ? { ...next, body: rareArmApart(next.body.slice(0, -1), last) } : next;
}

function inGcForm(body: readonly LoweredInstr[], written: Written): Instr[] {
  const known = written.lists.get(body);
  if (known) return known as Instr[];
  const instructions = body.map((instr) => {
    const next =
      written.instructions.get(instr) ??
      atPosition(
        rewriteChildren(gcInstruction(instr), (nested) => inGcForm(nested, written)),
        instr[SOURCE_POS],
      );
    if (next !== instr) written.instructions.set(instr, next);
    return next;
  });
  const result = keptList(body as LoweredInstr[], instructions);
  written.lists.set(body, result);
  return result as Instr[];
}

/** The GC form of an object operation. Any other instruction is returned as it is, with the lists nested in it. */
export function gcInstruction(instr: LoweredInstr): LoweredInstr {
  switch (instr.op) {
    case "object.null":
      if (instr.type === COMPARABLE_OBJECT) return { op: "ref.null.eq" };
      return { op: "ref.null", typeIdx: instr.type ?? ANY_OBJECT };
    case "object.is":
      return instr.nullable ? { op: "ref.test_null.eq" } : { op: "ref.test", typeIdx: instr.type };
    case "object.as":
      return { op: instr.nullable ? "ref.cast_null" : "ref.cast", typeIdx: instr.type };
    case "object.temporary":
      throw new Error("wasmgc backend: the engine manages the memory");
    case "sequence.get_lanes":
    case "sequence.set_lanes":
      throw new Error(`WasmGC has no ${instr.op}`);
    case "sequence.scan":
      throw new Error("wasmgc backend: a scan has no GC form before it is written out");
    case "sequence.matches":
      throw new Error("wasmgc backend: no vector holds elements of an array");
    default: {
      const form = GC_FORMS.get(instr.op);
      if (!form) return instr;
      const from = instr as unknown as Readonly<Record<string, unknown>>;
      const gc: Record<string, unknown> = { op: form.op };
      for (const name in form.fields) gc[name] = from[form.fields[name]!];
      if (instr.op === "record.new" && instr.sourceClosure) gc.sourceClosure = instr.sourceClosure;
      return gc as unknown as Instr;
    }
  }
}
