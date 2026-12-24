// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { retypeCode, retypeDefinition } from "./retype-module.js";
import { keepsTypeIdentities } from "./type-identities.js";

const COMPARABLE: ValType = { kind: "eqref" };
const value = (type: ValType): ValType => (type.kind === "anyref" ? COMPARABLE : type);

/**
 * Type every JavaScript value of a closed module `eqref` instead of `anyref`. All of them are small integers or objects
 * the module made itself: a host object could only come through an import or a parameter, and a closed module has
 * neither. An engine cannot tell from `anyref`, so each `ref.test` of a type with subtypes first asked whether the
 * reference is a Wasm object at all, and each identity comparison needed a test and a cast.
 */
export function comparableCarriers<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M {
  const types = mod.types.map((type) => retypeDefinition(type, value));
  if (!keepsTypeIdentities(mod, types)) return mod;
  const code = retypeCode(mod, value, (op) =>
    op.op === "object.null" && (op.type ?? ANY_OBJECT) === ANY_OBJECT ? { ...op, type: COMPARABLE_OBJECT } : op,
  );
  return { ...mod, types, ...code };
}
