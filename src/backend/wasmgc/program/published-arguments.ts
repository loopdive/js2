// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9684) A direct call of a function that reads its `arguments` or a rest parameter publishes how many arguments it passes, and
// those that are no parameters, in two globals (#7562). The callee takes both at its entry. Here such a call is one step,
// so that the two values can travel as operands like those of any other call (`invocation-context.ts`).
import { localGet, localSet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionSignatures, indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

/** The fields of the invocation context that a publication sets: the count and the further arguments. */
export const PUBLISHED = 6;

/** What a publication and its call can have between them beside arithmetic: nothing here calls or leaves. */
const PLAIN = new Set<NeutralInstr["op"]>([
  "local.get",
  "local.set",
  "local.tee",
  "global.get",
  "object.null",
  "object.as",
  "integer.box",
  "record.get",
  "record.new",
  "sequence.new_fixed",
]);

const isPlain = ({ op }: NeutralInstr): boolean => PLAIN.has(op) || /^(i32|i64|f64)\./.test(op);

const CALLS = new Set<NeutralInstr["op"]>(["call", "return_call", "function.call", "function.tail_call"]);

/** `mod` with the bodies of the publishing helpers in place of their calls. */
export function inlinePublishers<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  { publishers = [] }: InvocationContextSlots,
): M {
  const signature = physicalFunctionSignatures(
    indexPhysicalTypes(mod.types).entries,
    "expected a publisher's signature",
  );
  const bodies = new Map(
    publishers.flatMap((handle) => {
      const index = physicalFunctionIndex(mod, handle);
      const { body, locals, typeIdx } = mod.functions[index]!;
      const straight = !locals.length && body.every((op) => isPlain(op) || op.op === "global.set");
      return straight ? [[index, { body, params: signature(typeIdx).params }] as const] : [];
    }),
  );
  if (!bodies.size) return mod;
  const functions = mod.functions.map((fn, index): WasmFunction<NeutralInstr> => {
    if (bodies.has(index)) return { ...fn, body: [{ op: "unreachable" }] };
    let publishes = false;
    walkInstructionDag(fn.body, (op) => {
      publishes ||= op.op === "call" && bodies.has(physicalFunctionIndex(mod, op.funcIdx));
    });
    if (!publishes) return fn;
    const locals = [...fn.locals];
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] =>
      ops.flatMap((op) => {
        const helper = op.op === "call" ? bodies.get(physicalFunctionIndex(mod, op.funcIdx)) : undefined;
        if (!helper) return [rewriteChildren(op, rewrite)];
        const first = signature(fn.typeIdx).params.length + locals.length;
        locals.push(...helper.params.map((type, i) => ({ name: `published${i}`, type })));
        return [
          ...helper.params.map((_, i) => localSet(first + i)).reverse(),
          ...helper.body.map((step) => (step.op === "local.get" ? localGet(first + step.index) : step)),
        ];
      });
    return { ...fn, body: rewrite(fn.body), locals };
  });
  return { ...mod, functions };
}

/**
 * The calls in `body` that read what was published right before them: `reads` says what a callee may read. One that may
 * read all takes it. Where the callee's body stands in place of its call, helpers that only read the further arguments
 * come first. Undefined where another use of the two fields is possible.
 */
export function publishedCalls(
  body: NeutralInstr[],
  globals: readonly number[],
  reads: (call: NeutralInstr) => "nothing" | "extras" | "all",
): Set<NeutralInstr> | undefined {
  const calls = new Set<NeutralInstr>();
  const others = new Set<NeutralInstr>();
  const seen = new WeakSet<NeutralInstr[]>();
  let valid = true;
  const scan = (ops: NeutralInstr[]): void => {
    if (seen.has(ops)) return;
    seen.add(ops);
    let published = 0;
    for (const op of ops) {
      const field = op.op === "global.set" ? globals.indexOf(op.index) : -1;
      if (field > 0) published |= 1 << field;
      else if (CALLS.has(op.op)) {
        // An operand of the call can need a helper that knows nothing of the context.
        const read = reads(op);
        if (read === "nothing") continue;
        (published ? calls : others).add(op);
        valid &&= !published || published === PUBLISHED;
        if (read === "all") published = 0;
      } else valid &&= !published || isPlain(op);
      walkChildren(op, scan);
    }
    // Without a call of its own a publication is for whoever reads next.
    valid &&= !published;
  };
  scan(body);
  // One instruction can stand at two places.
  return valid && [...calls].every((op) => !others.has(op)) ? calls : undefined;
}
