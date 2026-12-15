// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import { builtinIdentityComparison, receiverPaths } from "./receiver-paths.js";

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

/** Share one producer scan across consumers. Each checks its own representation at the use. */
export function fusePropertyConsumers<M extends PhysicalModuleStorage>(
  mod: M,
  slots: NativeNumberSlots,
  getters: readonly number[],
  children: (op: Instr, visit: (ops: Instr[]) => Instr[]) => Instr,
): M {
  const tests = new Set([slots.isNumber, ...slots.primitiveTests]);
  const index = (op: Extract<Instr, { op: "call" }>) => physicalFunctionIndex(mod, op.funcIdx);
  const identity = slots.methodIdentity;
  const compare = mod.functions.length;
  let used = false;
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
        for (const [i, op] of ops.entries()) {
          // Only the adjacent zero-argument getter proves the right operand.
          // Preserve both evaluated operands and lazy realm initialization.
          const right = ops[i - 1];
          if (
            identity &&
            op.op === "call" &&
            index(op) === identity.strictEq &&
            right?.op === "call" &&
            identity.getters.has(index(right)) &&
            fromProperty(ops, i - 2)
          ) {
            used = true;
            out.push({ ...op, funcIdx: compare });
            continue;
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
              out.push(
                input,
                { op: "ref.test", typeIdx: -20 },
                {
                  op: "if",
                  blockType: op.blockType,
                  then: [input, { op: "ref.cast", typeIdx: -20 }, { op: "i31.get_s" }, { op: "f64.convert_i32_s" }],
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
                  ],
                },
              );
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
  if (used && identity) projected.functions.push(builtinIdentityComparison(mod.functions[identity.strictEq]!.typeIdx));
  return projected;
}
