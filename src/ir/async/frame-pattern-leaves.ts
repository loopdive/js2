// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8412) The names an array pattern binds in a suspending frame. The pattern runs in the `try` that closes its iterator
// (`dynamic/dynamic-iteration.ts`), and in a frame the code after a `try` is another state, which its handler enters
// too: a value defined inside has no definition there.
import { type BindingLeaf, underArrayPattern } from "../bindings/binding-pattern-plan.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { ScopeBinding } from "../from-ast.js";
import { irDynamic, type IrValueId } from "../nodes.js";

type LeafBinder = (leaf: BindingLeaf, value: IrValueId) => void;

/**
 * Run `lower`, a pattern over a dynamic value, binding its leaves through `bind`. A name under an array pattern stays a
 * value inside the pattern, where a default may read or capture it; past the pattern it is the value a slot carried out.
 */
export function carryPatternLeaves(
  { builder, scope }: { readonly builder: IrFunctionBuilder; readonly scope: Map<string, ScopeBinding> },
  bind: LeafBinder,
  lower: (bind: LeafBinder) => void,
): void {
  const carried = new Map<string, number>();
  lower((leaf, value) => {
    bind(leaf, value);
    const name = leaf.name.text;
    const binding = scope.get(name);
    if (!underArrayPattern(leaf) || binding?.kind !== "local" || binding.type.kind !== "dynamic") return;
    const slot = builder.declareSlot(name, { kind: "externref" });
    builder.emitSlotWrite(slot, binding.value);
    carried.set(name, slot);
  });
  for (const [name, slot] of carried)
    scope.set(name, { kind: "local", value: builder.emitSlotReadAs(slot, irDynamic()), type: irDynamic() });
}
