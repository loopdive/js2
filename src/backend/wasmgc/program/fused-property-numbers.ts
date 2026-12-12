// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import { walkChildren } from "../../../wasm/model/instruction-walk.js";

export interface NativeNumberSlots {
  readonly isNumber: number;
  readonly unboxNumber: number;
  readonly boxedNumber: number;
  readonly primitiveTests: readonly number[];
}

/** Specialize the arithmetic consumer of an already performed property Get. Both representations carry Numbers. */
export function fusePropertyNumbers<M extends PhysicalModuleStorage>(
  mod: M,
  slots: NativeNumberSlots,
  getters: readonly number[],
  children: (op: Instr, visit: (ops: Instr[]) => Instr[]) => Instr,
): M {
  const tests = new Set([slots.isNumber, ...slots.primitiveTests]);
  const index = (op: Extract<Instr, { op: "call" }>) => physicalFunctionIndex(mod, op.funcIdx);
  return {
    ...mod,
    functions: mod.functions.map((fn) => {
      const writes = new Map<number, Array<[Instr[], number]>>();
      const visited = new WeakSet<Instr[]>();
      let containsGet = false;
      const scan = (ops: Instr[]): void => {
        if (visited.has(ops)) return;
        visited.add(ops);
        for (const [i, op] of ops.entries()) {
          if (op.op === "call" && getters.includes(index(op))) containsGet = true;
          if (op.op === "local.set" || op.op === "local.tee") {
            const defs = writes.get(op.index) ?? [];
            defs.push([ops, i - 1]);
            writes.set(op.index, defs);
          }
          walkChildren(op, scan);
        }
      };
      scan(fn.body);
      if (!containsGet) return fn;
      const fromProperty = (ops: Instr[], at: number, depth: number): boolean => {
        if (depth > 10) return false;
        const op = ops[at];
        if (!op) return false;
        if (op.op === "call") return getters.includes(index(op));
        if (op.op === "local.tee") return fromProperty(ops, at - 1, depth + 1);
        if (op.op === "local.get") {
          const sites = writes.get(op.index);
          return !!sites?.length && sites.every(([body, i]) => fromProperty(body, i, depth + 1));
        }
        if (op.op === "block") return fromProperty(op.body, op.body.length - 1, depth + 1);
        return (
          op.op === "if" &&
          !!op.else &&
          fromProperty(op.then, op.then.length - 1, depth + 1) &&
          fromProperty(op.else, op.else.length - 1, depth + 1)
        );
      };
      const cache = new WeakMap<Instr[], Instr[]>();
      const rewrite = (ops: Instr[]): Instr[] => {
        const hit = cache.get(ops);
        if (hit) return hit;
        const out: Instr[] = [];
        cache.set(ops, out);
        for (const [i, op] of ops.entries()) {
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
            if (matched && predicate() && hasNumber && fromProperty(op.then, 0, 0)) {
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
}
