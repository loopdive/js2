// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localTee as tee,
  globalGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { callersOf } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { builtinOwnData } from "./builtin-own-data.js";
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { FunctionObjectSlots } from "./pending-function-objects.js";
import type { LiteralTableSlots } from "./literal-tables.js";
import type { StringMethodSlots } from "./string-method-cells.js";

export interface BuiltinSingletonReadSlots {
  readonly ownData?: { readonly get: number | undefined; readonly object: number };
  readonly literals?: LiteralTableSlots;
  readonly state: number;
  readonly initialize: number;
  readonly getters: ReadonlyMap<number, number>;
  /** (#9471) Where the program holds source function objects: what makes them. */
  readonly functionObjects?: FunctionObjectSlots;
  /** (#9614) Where the program reads methods of texts by name. */
  readonly stringMethods?: StringMethodSlots;
}
interface Sites extends BuiltinSingletonReadSlots {
  readonly program: ReadonlySet<number>;
}
const sitesByTypes = new WeakMap<readonly TypeDef[], Sites>();
const i32 = { kind: "i32" } as const;
const maxSitesPerFunction = 24;

export function registerBuiltinSingletonReads(types: readonly TypeDef[], slots: Sites): void {
  sitesByTypes.set(types, slots);
}

export function registeredBuiltinRealm(types: readonly TypeDef[]) {
  return sitesByTypes.get(types);
}

export function copyBuiltinSingletonReads(original: readonly TypeDef[], copy: readonly TypeDef[]): void {
  const slots = sitesByTypes.get(original);
  if (slots) registerBuiltinSingletonReads(copy, slots);
}

const getGlobal = (op: NeutralInstr | undefined, index: number) => op?.op === "global.get" && op.index === index;
const initialized = (op: NeutralInstr | undefined) => op?.op === "i32.const" && op.value === BUILTIN_REALM_INITIALIZED;
const straightLine = new Set([
  "local.get",
  "local.tee",
  "local.set",
  "global.get",
  "i32.const",
  "i64.const",
  "f64.const",
  "object.is",
  "object.as",
  "object.non_null",
  "object.is_null",
  "object.same",
  "record.get",
  "sequence.get",
  "sequence.length",
  "i32.eq",
  "i32.eqz",
  "i32.ne",
  "i32.and",
  "i32.or",
  "drop",
  "select",
]);

/** Retain exact source call nodes so receiver/method clones can use the proof
 * without confusing native bootstrap or JS property lookup bodies for callers. */
export function planBuiltinSingletonReads(original: PhysicalModuleStorage<NeutralInstr>) {
  const slots = sitesByTypes.get(original.types);
  if (!slots || original.imports.length || !slots.getters.size) return;
  const { state: realmState } = slots;
  const sourceCalls = new WeakSet<NeutralInstr>();
  const readsOriginal = callersOf(original, slots.getters);
  for (const index of slots.program) {
    const fn = original.functions[index];
    if (!fn || !readsOriginal(fn.body)) continue;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "call" && slots.getters.has(physicalFunctionIndex(original, op.funcIdx))) sourceCalls.add(op);
    });
  }
  return <M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M => {
    const types = indexPhysicalTypes(mod.types).entries;
    const match = directCallMatcher(mod);
    if (mod.globals[slots.state]?.type.kind !== "i32") return mod;
    const readers = new Map<
      number,
      { load: NeutralInstr[]; blockType: Extract<NeutralInstr, { op: "if" }>["blockType"] }
    >();
    for (const [getter, singleton] of slots.getters) {
      const fn = mod.functions[getter];
      const signature = fn && types[fn.typeIdx]?.definition;
      const body = fn?.body;
      if (
        !body ||
        (body.length !== 6 && body.length !== 7) ||
        fn.locals.length ||
        signature?.kind !== "func" ||
        signature.params.length ||
        signature.results.length !== 1
      )
        continue;
      const [state, ready, ne, slow, load, cast, conversion] = body;
      const result = signature.results[0]!;
      if (
        !getGlobal(state, slots.state) ||
        !initialized(ready) ||
        ne?.op !== "i32.ne" ||
        slow?.op !== "if" ||
        slow.blockType.kind !== "empty" ||
        slow.else?.length ||
        slow.then.length !== 1 ||
        !match(slow.then[0], slots.initialize) ||
        !getGlobal(load, singleton) ||
        cast?.op !== "object.non_null" ||
        (result.kind === "externref" ? conversion?.op !== "value.from_object" : conversion !== undefined) ||
        (result.kind !== "externref" && result.kind !== "anyref" && result.kind !== "eqref")
      )
        continue;
      readers.set(getter, { load: body.slice(4), blockType: { kind: "val", type: result } });
    }
    if (!readers.size) return mod;
    const ownData = builtinOwnData(mod, types, slots);
    const reads = callersOf(mod, readers);
    let changed = false;
    const functions = mod.functions.map((fn, index) => {
      const originalSource = slots.program.has(index);
      const signature = types[fn.typeIdx]?.definition;
      if (signature?.kind !== "func" || !reads(fn.body)) return fn;
      const local = signature.params.length + fn.locals.length;
      const extra: LocalDef[] = [];
      const allocate = (slot: LocalDef) => local + extra.push(slot) - 1;
      const inline = originalSource && ownData?.(allocate);
      let shared: number | undefined;
      let count = 0;
      const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
      function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
        const cached = memo.get(ops);
        if (cached) return cached;
        let knownReady = false;
        let priorCheck: number | undefined;
        const out: NeutralInstr[] = [];
        memo.set(ops, out);
        for (let at = 0; at < ops.length; at++) {
          const op = ops[at]!;
          const reader =
            op.op === "call" && (originalSource || sourceCalls.has(op))
              ? readers.get(physicalFunctionIndex(mod, op.funcIdx))
              : undefined;
          if (reader && count < maxSitesPerFunction) {
            count++;
            if (knownReady) {
              out.push(...reader.load);
            } else {
              if (priorCheck !== undefined) {
                shared ??= allocate({ name: "builtinRealmReady", type: i32 });
                if (priorCheck >= 0) out.splice(priorCheck, 0, tee(shared));
                priorCheck = -1;
                out.push(get(shared));
              } else {
                out.push(globalGet(realmState), n(BUILTIN_REALM_INITIALIZED), { op: "i32.eq" });
                priorCheck = out.length;
              }
              // A false cached result only takes the original getter. It cannot
              // claim readiness after reentry or if only part of bootstrap ran.
              out.push({ op: "if", blockType: reader.blockType, then: reader.load, else: [op] });
            }
            const site = inline && inline(ops, at, reader.load[0]!);
            if (site) {
              out.push(...site.body);
              at = site.end;
              // The original Get can call user code on a miss.
              knownReady = false;
              priorCheck = undefined;
            }
          } else {
            if (!straightLine.has(op.op)) {
              knownReady =
                op.op === "br_if" &&
                ops[at - 1]?.op === "i32.ne" &&
                initialized(ops[at - 2]) &&
                getGlobal(ops[at - 3], realmState);
              priorCheck = undefined;
            }
            out.push(rewriteChildren(op, rewrite));
          }
        }
        return out;
      }
      const body = rewrite(fn.body);
      if (!count) return fn;
      changed = true;
      return { ...fn, body, locals: extra.length ? [...fn.locals, ...extra] : fn.locals };
    });
    return changed ? { ...mod, functions } : mod;
  };
}
