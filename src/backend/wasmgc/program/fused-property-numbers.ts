// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { I31_HEAP_TYPE } from "../../../runtime/wasmgc/values/prototype-receiver-bodies.js";
import { signedNumberComparison } from "../../../shared/contracts/dynamic-operator-helpers.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import { readIdentityComparison, receiverPaths } from "./receiver-paths.js";

export interface NativeNumberSlots {
  readonly methodIdentity?: {
    readonly strictEq: number;
    readonly getters: ReadonlySet<number>;
  };
  readonly isNumber: number;
  readonly unboxNumber: number;
  readonly boxedNumber: number;
  readonly primitiveTests: readonly number[];
}

// An adjacent constant and comparison consume the conversion's only stack result.
// Every signed i31 and exact i32 bound is representable without rounding in f64.
function signedComparison(bound: Instr | undefined, compare: Instr | undefined): Instr[] | undefined {
  if (bound?.op !== "f64.const" || !Object.is(bound.value, bound.value | 0) || !compare) return;
  const op = signedNumberComparison(compare.op);
  return op && [{ ...bound, op: "i32.const" }, { op }];
}

/** Share one producer scan across consumers. Each checks its own representation at the use. */
export function fusePropertyConsumers<M extends PhysicalModuleStorage>(
  mod: M,
  slots: NativeNumberSlots,
  getters: readonly number[],
  object: number,
  children: (op: Instr, visit: (ops: Instr[]) => Instr[]) => Instr,
): M {
  const tests = new Set([slots.isNumber, ...slots.primitiveTests]);
  const index = (op: Extract<Instr, { op: "call" }>) => physicalFunctionIndex(mod, op.funcIdx);
  const identity = slots.methodIdentity;
  const extra: typeof mod.functions = [];
  let builtin: number | undefined, field: number | undefined;
  const append = (helper: (typeof extra)[number]): number => {
    const target = mod.functions.length + extra.length;
    extra.push(helper);
    return target;
  };
  const projected = {
    ...mod,
    functions: mod.functions.map((fn) => {
      const fromProperty = receiverPaths(fn.body, (op) => getters.includes(index(op)));
      if (!fromProperty) return fn;
      const cache = new WeakMap<Instr[], Instr[]>();
      const rewrite = (ops: Instr[]): Instr[] => {
        const hit = cache.get(ops);
        if (hit) return hit;
        const out: Instr[] = [];
        cache.set(ops, out);
        for (let i = 0; i < ops.length; i++) {
          const op = ops[i]!;
          // A builtin getter proves identity semantics. A property read only suggests
          // the specialization, so it needs a live object check on the evaluated value.
          const right = ops[i - 1];
          if (identity && op.op === "call" && index(op) === identity.strictEq) {
            const type = mod.functions[identity.strictEq]!.typeIdx;
            if (right?.op === "call" && identity.getters.has(index(right)) && fromProperty(ops, i - 2)) {
              builtin ??= append(readIdentityComparison(type, { kind: "proven" }));
              out.push({ ...op, funcIdx: builtin });
              continue;
            }
            if (fromProperty(ops, i - 1)) {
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
            let hasNumber = false;
            const predicate = (): boolean => {
              const test = ops[cursor--];
              const value = ops[cursor--];
              if (value?.op !== "local.get" || value.index !== use.index) return false;
              if (test?.op === "ref.is_null") return true;
              if (test?.op !== "call") return false;
              const target = index(test);
              hasNumber ||= target === slots.isNumber;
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
            if (matched && predicate() && hasNumber && fromProperty(op.then, 0)) {
              const first = cursor + 1;
              const old = out.splice(out.length - (i - first));
              const input: Instr = { op: "local.get", index: use.index };
              const comparison = signedComparison(ops[i + 1], ops[i + 2]);
              out.push(
                input,
                { op: "ref.test", typeIdx: I31_HEAP_TYPE },
                {
                  op: "if",
                  blockType: comparison ? { kind: "val", type: { kind: "i32" } } : op.blockType,
                  then: [
                    input,
                    { op: "ref.cast", typeIdx: I31_HEAP_TYPE },
                    { op: "i31.get_s" },
                    ...(comparison ?? [{ op: "f64.convert_i32_s" } as const]),
                  ],
                  else: [
                    input,
                    { op: "ref.test", typeIdx: slots.boxedNumber },
                    {
                      op: "if",
                      blockType: op.blockType,
                      then: [
                        input,
                        { op: "ref.cast", typeIdx: slots.boxedNumber },
                        { op: "struct.get", typeIdx: slots.boxedNumber, fieldIdx: 0 },
                      ],
                      else: [...old, children(op, rewrite)],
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
      return { ...fn, body: rewrite(fn.body) };
    }),
  };
  projected.functions.push(...extra);
  return projected;
}
