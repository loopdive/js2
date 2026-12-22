// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8412) The names an array pattern binds in a suspending frame. The pattern runs in the `try` that closes its iterator
// (`dynamic/dynamic-iteration.ts`), and in a frame the code after a `try` is another state, which its handler enters
// too: a value defined inside has no definition there.
import { underArrayPattern } from "../bindings/binding-pattern-plan.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { LeafBinder, ScopeBinding } from "../from-ast.js";
import { irDynamic } from "../nodes.js";

/** How a pattern over a dynamic value binds its names. */
export interface PatternLeaves {
  readonly bind: LeafBinder;
  /** Past the `try` of an array pattern, nested or not: the names it binds are the values their slots carried out. */
  readonly iterated?: () => void;
}

/**
 * Bind a pattern's leaves through `bind`. A name under an array pattern stays a plain value, which a later default may
 * read or capture: the bound one inside its `try`, and behind each `try` around it the one its slot holds.
 */
export function framePatternLeaves(
  { builder, scope }: { readonly builder: IrFunctionBuilder; readonly scope: Map<string, ScopeBinding> },
  bind: LeafBinder,
): PatternLeaves {
  const carried = new Map<string, number>();
  return {
    bind: (leaf, value) => {
      bind(leaf, value);
      const name = leaf.name.text;
      const binding = scope.get(name);
      if (!underArrayPattern(leaf) || binding?.kind !== "local" || binding.type.kind !== "dynamic") return;
      const slot = builder.declareSlot(name, { kind: "externref" });
      builder.emitSlotWrite(slot, binding.value);
      carried.set(name, slot);
    },
    iterated: () => {
      for (const [name, slot] of carried)
        scope.set(name, { kind: "local", value: builder.emitSlotReadAs(slot, irDynamic()), type: irDynamic() });
    },
  };
}
