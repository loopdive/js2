// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { globalGet, i32Const } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { isLocalAccess, rewriteChildren, walkInstructionDag, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { seek } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { projectionRewriter } from "./closed-projection.js";
import { remapReceiverLocals } from "./receiver-arguments.js";

const length = (op: NeutralInstr | undefined) => op?.op === "local.get" && op.index === 0;
const number = (op: NeutralInstr | undefined, value: number) => op?.op === "f64.const" && op.value === value;

// Match requireArrayLength exactly. For either zero the throw arm is dead,
// and the assignment canonicalizes -0 to +0 before any consumer sees it.
function validatesZero(body: NeutralInstr[]) {
  const branch = body[13],
    save = body[17];
  return (
    length(body[0]) &&
    number(body[1], 0) &&
    body[2]?.op === "f64.ge" &&
    length(body[3]) &&
    number(body[4], 2 ** 32) &&
    body[5]?.op === "f64.lt" &&
    body[6]?.op === "i32.and" &&
    length(body[7]) &&
    body[8]?.op === "f64.trunc" &&
    length(body[9]) &&
    body[10]?.op === "f64.eq" &&
    body[11]?.op === "i32.and" &&
    body[12]?.op === "i32.eqz" &&
    branch?.op === "if" &&
    branch.blockType.kind === "empty" &&
    !branch.else?.length &&
    length(body[14]) &&
    body[15]?.op === "f64.const" &&
    Object.is(body[15].value, 0) &&
    body[16]?.op === "f64.add" &&
    save?.op === "local.set" &&
    save.index === 0
  );
}

/** Only after denseInitialization established the storage construction and
 * shareEmptyElements supplied its empty sequence. Keep the actual length
 * descriptor, prototype read (including realm startup), and table policy. */
export function specializeEmptyArrays<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  create: number,
  boxNumber: number | undefined,
  test: number,
  empty: number,
): M {
  if (boxNumber === undefined || mod.imports.length) return mod;
  const factory = mod.functions[create]!;
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = types[factory.typeIdx]?.definition;
  const boxer = types[mod.functions[boxNumber]!.typeIdx]?.definition;
  const unary = (def: typeof signature) =>
    def?.kind === "func" &&
    def.params.length === 1 &&
    def.params[0]?.kind === "f64" &&
    def.results.length === 1 &&
    def.results[0]?.kind === "anyref";
  const match = directCallMatcher(mod);
  const { body } = factory;
  // Only the two proven consumers may depend on the input. Reject any
  // extra writes too, including ones hidden in the realm initialization.
  const limit = body[test + 1];
  if (
    !unary(signature) ||
    !unary(boxer) ||
    test < 22 ||
    !validatesZero(body) ||
    !length(body[20]) ||
    !match(body[21], boxNumber) ||
    !length(body[test]) ||
    limit?.op !== "f64.const" ||
    !(limit.value >= 0) ||
    body[test + 2]?.op !== "f64.le"
  )
    return mod;
  const zero: NeutralInstr[] = [
    ...body.slice(18, 20),
    i32Const(0),
    { op: "integer.box" },
    ...body.slice(22, test),
    globalGet(empty),
    ...body.slice(test + 4),
  ];
  let dependent = false;
  walkInstructionDag(zero, (op) => {
    if (isLocalAccess(op) && op.index === 0) dependent = true;
  });
  if (dependent) return mod;

  const target = mod.functions.length;
  let used = false;
  const rewrite = projectionRewriter(seek([], mod, { calls: [create] }), (ops, child) => {
    const out: NeutralInstr[] = [];
    for (const [i, op] of ops.entries()) {
      if (op.op === "call" && match(op, create) && number(ops[i - 1], 0)) {
        used = true;
        out.pop();
        out.push({ ...op, funcIdx: target });
      } else out.push(rewriteChildren(op, child));
    }
    return out;
  });
  const functions = mod.functions.map((fn) => withBody(fn, rewrite(fn.body)));
  if (!used) return mod;
  functions.push({
    name: "__create_empty_array",
    typeIdx: types.length,
    exported: false,
    locals: factory.locals,
    body: remapReceiverLocals(zero, (i) => i - 1),
  });
  return { ...mod, functions, types: [...mod.types, { kind: "func", params: [], results: [{ kind: "anyref" }] }] };
}
