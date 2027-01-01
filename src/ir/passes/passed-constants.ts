// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What calls pass as constants, and functions that have such a constant instead of a parameter (#10748, #10912). */
import { forkAllocInInstr, type AllocSiteRegistry } from "../analysis/alloc-registry.js";
import type { IrDefinitions } from "../analysis/value-ranges.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import type { IrFunction, IrInstr, IrValueId } from "../nodes.js";
import { redefiningParameters } from "./function-versions.js";

/** The instructions that make a constant, each from the one in front of it. */
export interface Constant {
  readonly key: string;
  readonly made: readonly IrInstr[];
}

/** The constant `value`: a literal, or one as a general value. */
export function constantOf(value: IrValueId, definitions: IrDefinitions): Constant | null {
  const made: IrInstr[] = [];
  for (let at: IrValueId | undefined = value; at !== undefined; ) {
    const instr = definitions.get(at);
    if (!instr) return null;
    made.unshift(instr);
    at = undefined;
    if (instr.kind === "coerce.to_externref") at = instr.value;
    else if (instr.kind === "intrinsic" && BOXES.has(instr.id)) at = instr.args[0];
    else if (!isLiteral(instr)) return null;
  }
  return { key: JSON.stringify(made.map(keyOf)), made };
}

const BOXES: ReadonlySet<string> = new Set(["js.number.box", "js.boolean.box"]);

const isLiteral = (instr: IrInstr): boolean =>
  instr.kind === "const" ||
  (instr.kind === "string.const" && !instr.message) ||
  (instr.kind === "intrinsic" && instr.id === "js.value.undefined" && !instr.provider);

/** What tells one constant from another. JSON has no `-0` and no NaN. */
function keyOf(instr: IrInstr): unknown {
  if (instr.kind === "const")
    return [instr.resultType, instr.value.kind, "value" in instr.value && textOf(instr.value.value)];
  if (instr.kind === "string.const") return [instr.resultType, instr.value];
  return [instr.resultType, instr.kind, instr.kind === "intrinsic" && instr.id];
}

const textOf = (value: unknown): string => (Object.is(value, -0) ? "-0" : String(value));

/**
 * `fn` with `constants` for the parameters at their positions. The signature stays, as the environment of a closure names
 * it, and a parameter that nothing reads costs nothing.
 */
export const withConstants = (
  fn: IrFunction,
  constants: ReadonlyMap<number, Constant>,
  registry: AllocSiteRegistry | undefined,
): IrFunction =>
  redefiningParameters(fn, constants, ({ made }, { value: result, type }, _, site, fresh) => {
    let last: IrValueId | undefined;
    return {
      type,
      made: made.map((instr, index) => {
        const value = index === made.length - 1 ? result : fresh.next();
        const from = last;
        last = value;
        return forkAllocInInstr({ ...mapDirectUses(instr, () => from!), result: value, site } as IrInstr, registry);
      }),
    };
  });
