// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { projectionRewriter } from "../backend/wasmgc/program/closed-projection.js";
import { mayContain, seek } from "../wasm/physical/code-columns.js";
import {
  localGet as get,
  localSet as set,
  recordGet,
  objectAs,
  objectIs,
  i32Const,
  i32If,
} from "../runtime/wasmgc/values/emit-idioms.js";
import { NATIVE_STR_FIELD_LEN, NATIVE_STR_FIELD_DATA } from "../runtime/wasmgc/values/string-layouts.js";
import { rewriteChildren, walkChildren, walkInstructionMultiplicity } from "../wasm/model/instruction-walk.js";
import type { CopyingConcatSlots, FuncTypeDef } from "../wasm/model/module-records.js";
import type { NeutralInstr } from "../wasm/model/neutral-instructions.js";
import { indexPhysicalTypes, physicalFunctionSignatures } from "../wasm/physical/type-layout.js";
import { importCount, physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import type { NeutralProgram } from "./library-bodies.js";

/** A discarded assignment can store the result in a temporary before writing the source local. */
function destination(body: NeutralInstr[], after: number) {
  const pos = body[after]?.op === "value.from_object" ? after + 1 : after;
  const store = body[pos];
  if (store?.op !== "local.set") return;
  const load = body[pos + 1],
    target = body[pos + 2];
  return load?.op === "local.get" && load.index === store.index && target?.op === "local.set"
    ? target.index
    : store.index;
}

/** (#10437) Multiple joins feeding the same local in one loop often build a string in pieces.
 * This only chooses storage. Even mutually exclusive writes keep both operands and every use. */
function repeatedJoins(body: NeutralInstr[], callees: ReadonlySet<number>) {
  type Site = { ops: NeutralInstr[]; index: number };
  type Writes = Map<number, Site>;
  const chosen = new Map<NeutralInstr[], Set<number>>();
  const mark = ({ ops, index }: Site) => {
    const indices = chosen.get(ops) ?? new Set<number>();
    indices.add(index);
    chosen.set(ops, indices);
  };
  // A restored library may share an instruction or a whole buffer with a non-loop use.
  const visits = walkInstructionMultiplicity([body]);
  const pending: [NeutralInstr[], Writes?][] = [[body]];
  while (pending.length) {
    const [ops, writes] = pending.pop()!;
    for (let index = 0; index < ops.length; index++) {
      const op = ops[index]!;
      if (writes && op.op === "call" && callees.has(op.funcIdx)) {
        const to = destination(ops, index + 1);
        if (to === undefined) continue;
        const earlier = writes.get(to);
        if (earlier) {
          mark(earlier);
          mark({ ops, index });
        } else writes.set(to, { ops, index });
        continue;
      }
      walkChildren(op, (child) => {
        if (visits.get(child) === 1) pending.push([child, op.op === "loop" ? new Map() : writes]);
      });
    }
  }
  return chosen;
}

/** A small slice may keep a large backing sequence alive. In that case let the original
 * helper copy it. A rope is already shared and a literal belongs to the module. */
function isView(slots: CopyingConcatSlots, local: number): NeutralInstr[] {
  const flat = slots.strTypeIdx;
  return [
    get(local),
    objectIs(flat),
    i32If(
      [
        get(local),
        objectAs(flat),
        recordGet(flat, NATIVE_STR_FIELD_DATA),
        { op: "sequence.length" },
        get(local),
        recordGet(slots.anyStrTypeIdx, NATIVE_STR_FIELD_LEN),
        { op: "i32.ne" },
      ],
      [i32Const(0)],
    ),
  ];
}

/** Both lengths are read before testing for empty text, just as in the original call.
 * Reuse its empty operand policy. A nonempty pair has the usual long string representation. */
function join(slots: CopyingConcatSlots, call: NeutralInstr, left: number, signature: FuncTypeDef): NeutralInstr[] {
  const right = left + 1;
  const length = (index: number) => [get(index), recordGet(slots.anyStrTypeIdx, NATIVE_STR_FIELD_LEN)];
  return [
    set(right),
    set(left),
    ...length(left),
    { op: "i32.eqz" },
    ...length(right),
    { op: "i32.eqz" },
    { op: "i32.or" },
    i32If([i32Const(1)], [...isView(slots, left), ...isView(slots, right), { op: "i32.or" }]),
    {
      op: "if",
      blockType: { kind: "val", type: signature.results[0]! },
      then: [get(left), get(right), call],
      else: [
        ...length(left),
        ...length(right),
        { op: "i32.add" },
        get(left),
        get(right),
        { op: "record.new", type: slots.consStrTypeIdx },
      ],
    },
  ];
}

/** The objects of linear memory have no texts that grow in shared data. */
export function withCopyingConcat(program: NeutralProgram): NeutralProgram {
  const slots = program.copyingConcat;
  if (!slots) return program;
  const target = physicalFunctionIndex(program, slots.concat);
  const imports = importCount(program, "func");
  const bodies = new Map(
    (slots.batches ?? []).map((batch) => [physicalFunctionIndex(program, batch.handle) - imports, batch]),
  );
  bodies.set(target - imports, { handle: slots.concat, locals: slots.locals, body: slots.body });
  const calls = seek([], program, { calls: [target] });
  const signature = physicalFunctionSignatures(
    indexPhysicalTypes(program.types).entries,
    "expected a function in linear string lowering",
  );
  const concat = signature(program.functions[target - imports]!.typeIdx);
  const functions = program.functions.map((fn, index) => {
    const replacement = bodies.get(index);
    if (replacement) return { ...fn, locals: replacement.locals, body: replacement.body };
    if (!fn.ofProgram || !mayContain(fn.body, calls)) return fn;
    const chosen = repeatedJoins(fn.body, calls.callees);
    if (!chosen.size) return fn;
    const left = signature(fn.typeIdx).params.length + fn.locals.length;
    const operands = concat.params.map((type, i) => ({ name: `part${i}`, type }));
    const rewrite = projectionRewriter(calls, (ops, child) => {
      const sites = chosen.get(ops);
      return ops.flatMap((op, i) => (sites?.has(i) ? join(slots, op, left, concat) : [rewriteChildren(op, child)]));
    });
    return { ...fn, locals: [...fn.locals, ...operands], body: rewrite(fn.body) };
  });
  return { ...program, functions };
}
