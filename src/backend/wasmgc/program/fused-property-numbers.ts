// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { numberComparisonOf, numberComparisonOperator } from "../../../shared/contracts/number-comparisons.js";
import { withBody } from "../../../wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { inlineReturnedIdentity, readIdentityComparison, receiverPaths } from "./receiver-paths.js";

import type { NativeNumberSlots } from "./number-projection.js";

// An adjacent constant and comparison consume the conversion's only stack result.
// Every signed i31 and exact i32 bound is representable without rounding in f64.
function signedComparison(
  bound: NeutralInstr | undefined,
  compare: NeutralInstr | undefined,
): NeutralInstr[] | undefined {
  if (bound?.op !== "f64.const" || !Object.is(bound.value, bound.value | 0) || !compare) return;
  const comparison = numberComparisonOf(compare.op);
  if (comparison?.operands !== "f64") return;
  return [{ ...bound, op: "i32.const" }, { op: numberComparisonOperator(comparison.relation, "int32") }];
}

/** Share one producer scan across consumers. Each checks its own representation at the use. */
export function fusePropertyConsumers<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeNumberSlots,
  getters: readonly number[],
  object: number | undefined,
  children: (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
  onObjectIdentity?: (index: number) => void,
  onBuiltinIdentity?: (index: number) => void,
): M {
  const tests = new Set([slots.isNumber, ...slots.primitiveTests]);
  const index = (op: Extract<NeutralInstr, { op: "call" }>) => physicalFunctionIndex(mod, op.funcIdx);
  const identity = slots.methodIdentity;
  const extra: typeof mod.functions = [];
  let builtin: number | undefined, field: number | undefined;
  const append = (helper: (typeof extra)[number]): number => {
    const target = mod.functions.length + extra.length;
    extra.push(helper);
    return target;
  };
  // Keep the i31 and boxed-double paths in the caller. On other inputs,
  // share exactly the original primitive predicate and ToNumber continuation.
  // Never move the Get, a caller-local write or an enclosing branch.
  const entries = indexPhysicalTypes(mod.types).entries;
  const numberType = (target: number) => {
    const fn = mod.functions[target];
    const type = fn && entries[fn.typeIdx]?.definition;
    return (
      type?.kind === "func" &&
      type.params.length === 1 &&
      type.params[0]?.kind === "anyref" &&
      type.results.length === 1 &&
      type.results[0]?.kind === "f64"
    );
  };
  const shared = new Map<string, { first: NeutralInstr[]; target?: number }>();
  const continuation = (
    input: Extract<NeutralInstr, { op: "local.get" }>,
    tests: NeutralInstr[],
    predicates: readonly (number | "null")[],
    op: Extract<NeutralInstr, { op: "if" }>,
    exposed: ReadonlySet<number>,
  ): NeutralInstr[] | undefined => {
    const tail = op.else!;
    const [arg, slow, set, get] = tail;
    if (arg?.op !== "local.get" || arg.index !== input.index || slow?.op !== "call") return;
    if (
      tail.length !== 2 &&
      !(
        tail.length === 4 &&
        set?.op === "local.set" &&
        get?.op === "local.get" &&
        set.index === get.index &&
        !exposed.has(set.index)
      )
    )
      return;
    const convert = index(slow);
    if (!numberType(slots.unboxNumber) || !numberType(convert)) return;
    const key = [convert, ...predicates].join(",");
    const known = shared.get(key);
    if (!known) {
      // Only outline repetitions. This array is private to the new conversion.
      const first: NeutralInstr[] = [...tests, op];
      shared.set(key, { first });
      return first;
    }
    if (known.target === undefined) {
      const arg0: NeutralInstr = { op: "local.get", index: 0 };
      known.target = append({
        name: extra.some((fn) => fn.name === "__convert_read_number")
          ? `__convert_read_number_${extra.length}`
          : "__convert_read_number",
        typeIdx: mod.functions[slots.unboxNumber]!.typeIdx,
        exported: false,
        locals: [],
        body: [
          ...tests.map((test) => (test.op === "local.get" ? arg0 : test)),
          { ...op, then: [arg0, op.then[1]!], else: [arg0, slow] },
        ],
      });
      const firstInput = known.first[0]!;
      known.first.splice(0, known.first.length, firstInput, { op: "call", funcIdx: known.target });
    }
    return [input, { op: "call", funcIdx: known.target }];
  };
  const projected = {
    ...mod,
    functions: mod.functions.map((fn) => {
      const { fromProperty, exposedReads, returnedBase } = receiverPaths(fn.body, (op) => getters.includes(index(op)));
      const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
      const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
        const hit = cache.get(ops);
        if (hit) return hit;
        const out: NeutralInstr[] = [];
        cache.set(ops, out);
        for (let i = 0; i < ops.length; i++) {
          const op = ops[i]!;
          // A builtin getter proves identity semantics. A property read only suggests
          // the specialization, so it needs a live object check on the evaluated value.
          const right = ops[i - 1];
          if (identity && op.op === "call" && index(op) === identity.strictEq) {
            const type = mod.functions[identity.strictEq]!.typeIdx;
            if (right?.op === "call" && identity.getters.has(index(right))) {
              if (builtin === undefined) {
                builtin = append(readIdentityComparison(type, { kind: "proven" }));
                onBuiltinIdentity?.(builtin);
              }
              out.push({ ...op, funcIdx: builtin });
              continue;
            }
            // A parameter on the right can supply the object witness too.
            // Test its actual value after the property read, even when mutated.
            const sig = entries[fn.typeIdx]?.definition;
            const parameter =
              right?.op === "local.get" && sig?.kind === "func" && sig.params[right.index]?.kind === "anyref";
            const left = ops[i - 2];
            if (
              object !== undefined &&
              left?.op === "local.get" &&
              right?.op === "local.get" &&
              out.at(-2) === left &&
              out.at(-1) === right &&
              returnedBase(ops, i - 2)
            ) {
              // No observable instruction lies between these loads. Keep
              // the original order and target on the primitive edge.
              out.splice(-2, 2, ...inlineReturnedIdentity(left, right, object, op));
              continue;
            }
            if (object !== undefined && (fromProperty(ops, i - 1) || (parameter && fromProperty(ops, i - 2)))) {
              field ??= append(readIdentityComparison(type, { kind: "guarded", object, strictEq: identity.strictEq }));
              out.push({ ...op, funcIdx: field });
              continue;
            }
          }
          const use = op.op === "if" ? op.then[0] : undefined;
          const unbox = op.op === "if" ? op.then[1] : undefined;
          if (
            op.op === "if" &&
            op.blockType.kind === "val" &&
            op.blockType.type.kind === "f64" &&
            op.then.length === 2 &&
            use?.op === "local.get" &&
            unbox?.op === "call" &&
            index(unbox) === slots.unboxNumber &&
            op.else
          ) {
            // Match only the disjunction of known pure native primitive tests on the same saved value.
            // The fallback retains the original condition, including its nonnumeric arms.
            let cursor = i - 1;
            // The reverse walk fixes the order of this left-associated OR chain.
            const predicates: (number | "null")[] = [];
            const predicate = (): boolean => {
              const test = ops[cursor--];
              const value = ops[cursor--];
              if (value?.op !== "local.get" || value.index !== use.index) return false;
              if (test?.op === "object.is_null") {
                predicates.push("null");
                return true;
              }
              if (test?.op !== "call") return false;
              const target = index(test);
              predicates.push(target);
              return tests.has(target);
            };
            let matched = true;
            while (ops[cursor]?.op === "i32.or") {
              cursor--;
              if (!predicate()) {
                matched = false;
                break;
              }
            }
            if (matched && predicate() && predicates.includes(slots.isNumber) && fromProperty(op.then, 0)) {
              const first = cursor + 1;
              const old = out.splice(out.length - (i - first));
              const input: NeutralInstr = { op: "local.get", index: use.index };
              const comparison = signedComparison(ops[i + 1], ops[i + 2]);
              out.push(
                input,
                { op: "object.is", type: SMALL_INTEGER },
                {
                  op: "if",
                  blockType: comparison ? { kind: "val", type: { kind: "i32" } } : op.blockType,
                  then: [
                    input,
                    { op: "object.as", type: SMALL_INTEGER },
                    { op: "integer.unbox" },
                    ...(comparison ?? [{ op: "f64.convert_i32_s" } as const]),
                  ],
                  else: [
                    input,
                    { op: "object.is", type: slots.boxedNumber },
                    {
                      op: "if",
                      blockType: op.blockType,
                      then: [
                        input,
                        { op: "object.as", type: slots.boxedNumber },
                        { op: "record.get", type: slots.boxedNumber, field: 0 },
                      ],
                      else: continuation(input, old, predicates, op, exposedReads) ?? [...old, children(op, rewrite)],
                    },
                    // Keep the original f64 comparison after either slow conversion at the same branch depth.
                    ...(comparison ? [ops[i + 1]!, ops[i + 2]!] : []),
                  ],
                },
              );
              if (comparison) i += 2;
              continue;
            }
          }
          out.push(children(op, rewrite));
        }
        return out;
      };
      return withBody(fn, rewrite(fn.body));
    }),
  };
  projected.functions.push(...extra);
  if (field !== undefined) onObjectIdentity?.(field);
  return projected;
}
