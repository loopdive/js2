// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { isLocalAccess, walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { callersOf, holdersOf } from "../../../wasm/physical/body-contents.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";

const operand = (op: NeutralInstr) =>
  op.op === "global.get" || op.op === "local.get" || op.op === "i32.const" || op.op === "object.null";

type Constant = Extract<NeutralInstr, { op: "global.get" | "i32.const" }>;
interface CursorFamily {
  readonly original: number;
  readonly projected: number;
  readonly constants: Map<number, Constant | undefined>;
  calls: number;
}

/** All entries to a projected cursor are known, including any calls through
 * its original native adapter. Keep the existing ABI and operand evaluation. */
export function cursorLiteralArguments(
  mod: PhysicalModuleStorage<NeutralInstr>,
  pairs: ReadonlyMap<number, number>,
  hashedString: number,
): ReadonlyMap<number, ReadonlyMap<number, Constant>> {
  const proofs = new Map<number, ReadonlyMap<number, Constant>>();
  if (mod.imports.length || !pairs.size) return proofs;
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const fn = mod.functions[index];
    const type = fn && types[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const indexOf = (op: Extract<NeutralInstr, { op: "call" | "return_call" | "function.value" }>) =>
    physicalFunctionIndex(mod, op.op === "function.value" ? op.function : op.funcIdx);
  const owners = new Map<number, CursorFamily>();
  for (const [original, projected] of pairs) {
    const adapter = mod.functions[original];
    const helper = mod.functions[projected];
    const from = signature(original);
    const to = signature(projected);
    if (!adapter || !helper || adapter.exported || helper.exported || adapter.locals.length || !from || !to) continue;
    const arity = from.params.length;
    const nullView = adapter.body[arity],
      delegate = adapter.body[arity + 1],
      view = to.params[arity];
    if (
      to.params.length !== arity + 1 ||
      adapter.body.length !== arity + 2 ||
      nullView?.op !== "object.null" ||
      view?.kind !== "ref_null" ||
      nullView.type !== view.typeIdx ||
      delegate?.op !== "call" ||
      indexOf(delegate) !== projected ||
      !adapter.body.slice(0, arity).every((op, i) => op.op === "local.get" && op.index === i)
    )
      continue;
    const mutable = new Set<number>();
    walkInstructionDag(helper.body, (op) => {
      if (isLocalAccess(op) && op.op !== "local.get") mutable.add(op.index);
    });
    const constants = new Map<number, Constant | undefined>();
    for (const [i, param] of from.params.entries()) {
      if ((param.kind === "anyref" || param.kind === "i32") && !mutable.has(i)) constants.set(i, undefined);
    }
    const family = { original, projected, constants, calls: 0 };
    owners.set(original, family);
    owners.set(projected, family);
  }
  const markEscaped = (index: number) => {
    const family = owners.get(index);
    if (family) family.constants.clear();
  };
  for (const { desc } of mod.exports) if (desc.kind === "func") markEscaped(desc.index);
  for (const element of mod.elements)
    for (const handle of element.funcIndices) markEscaped(physicalFunctionIndex(mod, handle));
  for (const handle of mod.declaredFuncRefs) markEscaped(physicalFunctionIndex(mod, handle));
  if (mod.startFuncIdx !== undefined) markEscaped(physicalFunctionIndex(mod, mod.startFuncIdx));
  for (const { init } of mod.globals)
    walkInstructionDag(init, (op) => {
      if (op.op === "function.value") markEscaped(indexOf(op));
    });

  const calls = callersOf(mod, owners);
  const holds = holdersOf(mod, owners);
  for (const [caller, fn] of mod.functions.entries()) {
    if (!calls(fn.body) && !holds(fn.body)) continue;
    const pending = [fn.body];
    const seen = new WeakSet<NeutralInstr[]>();
    while (pending.length) {
      const body = pending.pop()!;
      if (seen.has(body)) continue;
      seen.add(body);
      for (const [i, op] of body.entries()) {
        walkChildren(op, (child) => pending.push(child));
        if (op.op === "function.value") {
          markEscaped(indexOf(op));
          continue;
        }
        if (op.op !== "call" && op.op !== "return_call") continue;
        const callee = indexOf(op),
          family = owners.get(callee);
        if (!family?.constants.size) continue;
        if (caller === family.original && callee === family.projected) continue; // Authenticated adapter.
        const type = signature(callee)!;
        const arity = type.params.length;
        const args = i >= arity ? body.slice(i - arity, i) : [];
        if (args.length !== arity || !args.every(operand)) {
          family.constants.clear();
          continue;
        }
        for (const [param, known] of family.constants) {
          const value = args[param];
          if (
            value?.op === "global.get" &&
            type.params[param]?.kind === "anyref" &&
            (family.calls === 0 || (known?.op === "global.get" && known.index === value.index)) &&
            literalPropertyKey(mod.globals[value.index], hashedString)
          )
            family.constants.set(param, value);
          else if (
            value?.op === "i32.const" &&
            type.params[param]?.kind === "i32" &&
            (family.calls === 0 || (known?.op === "i32.const" && known.value === value.value))
          )
            family.constants.set(param, value);
          else family.constants.delete(param);
        }
        family.calls++;
      }
    }
  }
  for (const family of owners.values()) {
    if (!family.calls || family.projected === family.original) continue;
    const proved = new Map<number, Constant>();
    for (const [param, constant] of family.constants) if (constant !== undefined) proved.set(param, constant);
    if (proved.size) proofs.set(family.projected, proved);
  }
  return proofs;
}
