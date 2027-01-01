// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8731) §15.10 proper tail calls: a call in tail position of strict source code gives up its caller's frame. A source
 * function's own returns name it (`properTail`, from its IR function), and what such a function reaches in tail position
 * follows. A dispatcher keeps `this`, the argument count and the extra arguments in its frame to restore them; its tail
 * form does not. Where an ordinary dispatcher call began the chain, that one restores them. Where a direct call did,
 * nothing does, and no one sees it: a function reads its own state at entry only (`IrFunctionBuilder`), a dispatcher
 * sets its callee's, and an export starts clean (`cleanEntries`). It runs after every pass that moves or matches a
 * `call`.
 */
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots } from "../../../wasm/model/module-records.js";
import { replaceTailCalls, type TailCall as TailCallOf } from "../../../wasm/model/tail-calls.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { sameValTypes } from "../../../wasm/physical/function-types.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { cleanEntries } from "./clean-entries.js";
import { freeName } from "./function-names.js";
import { invocationExpression } from "./invocation-scope.js";
import { opNumber } from "../../../wasm/physical/operation-numbers.js";
import {
  type Packed,
  type PackedCode,
  type PackedFunction,
  packFunction,
  unpackFunction,
} from "../../../wasm/physical/packed-code.js";

const RETURN = opNumber("return");

type TailCall = TailCallOf<NeutralInstr>;
type Module = Packed<PhysicalModuleStorage<NeutralInstr>> & { invocationContext?: InvocationContextSlots };

/** `writes` (#10767): the globals that functions write which are left out of `mod`. Those have tail forms already. */
export function replaceTailFrames<M extends Module>(mod: M, writes?: ReadonlySet<number>): M {
  const { module, hasTailForms } = withTailCalls(mod);
  return hasTailForms || writes ? cleanEntries(module, module.invocationContext!, writes) : module;
}

function withTailCalls<M extends Module>(mod: M): { readonly module: M; readonly hasTailForms: boolean } {
  const unchanged = { module: mod, hasTailForms: false };
  const { code } = mod;
  const sources = new Set([...mod.functions.keys()].filter((f) => returnsProperly(code, mod.functions[f]!.list)));
  if (sources.size === 0) return unchanged;
  const functions: PackedFunction[] = [...mod.functions];
  const signatures = indexPhysicalTypes(mod.types).entries;
  const results = (typeIdx: number): readonly ValType[] => {
    const { definition } = signatures[typeIdx]!;
    const type = definition.kind === "sub" ? definition.type : definition;
    if (type.kind !== "func") throw new Error("tail call of a type that is no function");
    return type.results;
  };
  const slots = mod.invocationContext;
  const adapters = new Set(slots?.adapters.map((handle) => physicalFunctionIndex(mod, handle)));
  const tailForms = new Map<number, number>();
  const names = new Set(mod.functions.map((fn) => fn.name));

  /** The function a tail call of `f` enters: a dispatcher's tail form, made on demand, else the callee itself. */
  const entry = (f: number, handle: number): number => {
    if (!adapters.has(f)) return handle;
    const made = tailForms.get(f);
    if (made !== undefined) return made;
    const fn = unpackFunction(code, mod.functions[f]!);
    const index = functions.push(mod.functions[f]!) - 1;
    tailForms.set(f, index);
    // A dispatcher whose context became parameters has nothing to restore: its body is the expression. One that is not
    // recognised keeps its restore behind the call, and with it its frame.
    const body = invocationExpression(fn.body, slots!.globals, slots!.constructRecord) ?? fn.body;
    functions[index] = packFunction(code, {
      ...fn,
      name: freeName(names, `${fn.name}__tail`),
      exported: false,
      body: replaceTailCalls(body, true, { leaves: () => true, replace: (call) => replacement(fn, call) }),
    });
    return index;
  };
  const replacement = (fn: Pick<PackedFunction, "typeIdx">, call: TailCall): NeutralInstr | undefined => {
    const own = results(fn.typeIdx);
    const fits = (typeIdx: number) => sameValTypes(results(typeIdx), own);
    if (call.op === "function.call") return fits(call.type) ? { op: "function.tail_call", type: call.type } : undefined;
    const callee = physicalFunctionIndex(mod, call.funcIdx);
    if (!fits(mod.functions[callee]!.typeIdx)) return undefined;
    return { op: "return_call", funcIdx: entry(callee, call.funcIdx) };
  };

  const leaving = new Set<number>();
  for (const f of sources) {
    const fn = unpackFunction(code, mod.functions[f]!);
    const replace = (call: TailCall) => {
      const replaced = replacement(fn, call);
      if (replaced) leaving.add(f);
      return replaced;
    };
    // A method the profile inlined into `f` leaves its region by a branch.
    const body = replaceTailCalls(fn.body, false, {
      leaves: (op) => op.properTail === true,
      replace,
      throughBranches: true,
    });
    if (leaving.has(f)) functions[f] = packFunction(code, { ...fn, body });
  }
  if (leaving.size === 0) return unchanged;
  // Code that only passes on such a function's result (a class member's value, a guarded method) is in its chain.
  const leaves = (callee: number): boolean => leaving.has(physicalFunctionIndex(mod, callee));
  for (const [f, packed] of mod.functions.entries()) {
    if (sources.has(f) || !callsOne(code, packed.list, leaves)) continue;
    const fn = unpackFunction(code, packed);
    let forwards = false;
    const replace = (call: TailCall) => {
      if (call.op !== "call" || !leaves(call.funcIdx)) return undefined;
      const replaced = replacement(fn, call);
      forwards ||= replaced !== undefined;
      return replaced;
    };
    const body = replaceTailCalls(fn.body, false, { leaves: () => true, replace });
    if (forwards) functions[f] = packFunction(code, { ...fn, body });
  }
  return { module: { ...mod, functions }, hasTailForms: tailForms.size > 0 };
}

const returnsProperly = (code: PackedCode, body: number): boolean =>
  code.some(body, (row) => code.op[row] === RETURN && code.isMarked(row, "properTail"));

const callsOne = (code: PackedCode, body: number, sought: (callee: number) => boolean): boolean =>
  code.some(body, (row) => {
    const callee = code.callee(row);
    return callee !== undefined && sought(callee);
  });
