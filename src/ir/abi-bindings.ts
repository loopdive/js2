// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export { irGlobalBindingKey, sameIrGlobalBinding } from "./core/global-binding-keys.js";
export { irTypeBindingKey } from "./core/type-binding-keys.js";
import { requireNonEmpty, requireBindingId, requireSourceGlobalCapability } from "./core/binding-key-primitives.js";
import { irModuleGlobalBindingId } from "./core/module-binding-ids.js";
export {
  arePairedIrModuleGlobalBindingIds,
  irModuleGlobalBindingId,
  irModuleTdzGlobalBindingId,
  parseIrModuleGlobalBindingId,
} from "./core/module-binding-ids.js";
import { createIrBindingId } from "./identity-values.js";
import type { IrBindingId, IrClassId, IrSourceId, IrUnitId } from "./identity.js";
import type { IrGlobalBinding, IrGlobalRef, IrTypeRef } from "./nodes.js";
import { typeRef } from "./core/type-references.js";
export { irSupportTypeRef } from "./core/type-references.js";

type IrBindingOwnerId = IrSourceId | IrUnitId | IrClassId;

function globalRef(name: string, binding: IrGlobalBinding): IrGlobalRef {
  requireBindingId(binding.bindingId, "global bindingId", "global");
  return Object.freeze({
    kind: "global",
    name: requireNonEmpty(name, "global compatibility name"),
    binding: Object.freeze(binding),
  });
}

/** Exact source-owned value storage for one top-level declaration ordinal. */
export function irModuleGlobalRef(
  sourceId: IrSourceId,
  declarationOrdinal: number,
  adapterName: string,
  capability?: "dom",
): IrGlobalRef {
  return globalRef(adapterName, {
    kind: "source",
    bindingId: irModuleGlobalBindingId(sourceId, declarationOrdinal),
    ...(requireSourceGlobalCapability(capability) ? { capability } : {}),
  });
}

/** Rehydrate a source-owned reference from its already-planned exact binding. */
export function irSourceGlobalRef(bindingId: IrBindingId, adapterName: string, capability?: "dom"): IrGlobalRef {
  return globalRef(adapterName, {
    kind: "source",
    bindingId: requireBindingId(bindingId, "source global bindingId", "global"),
    ...(requireSourceGlobalCapability(capability) ? { capability } : {}),
  });
}

/** Reference compiler support storage derived from a structural owner/role. */
export function irSupportGlobalRef(
  ownerId: IrBindingOwnerId,
  role: string,
  adapterName: string,
  ordinal?: number,
): IrGlobalRef {
  const checkedRole = requireNonEmpty(role, "support global role");
  return globalRef(adapterName, {
    kind: "support",
    bindingId: createIrBindingId({
      ownerId: requireNonEmpty(ownerId, "support global owner identity") as IrBindingOwnerId,
      domain: "global",
      role: checkedRole,
      ordinal,
    }),
  });
}

/** Reference a source-owned non-class type intention. */
export function irSourceTypeRef(
  ownerId: IrSourceId | IrUnitId,
  role: string,
  adapterName: string,
  ordinal?: number,
): IrTypeRef {
  const checkedRole = requireNonEmpty(role, "source type role");
  return typeRef(adapterName, {
    kind: "source",
    bindingId: createIrBindingId({
      ownerId: requireNonEmpty(ownerId, "source type owner identity") as IrSourceId | IrUnitId,
      domain: "type",
      role: checkedRole,
      ordinal,
    }),
  });
}

/** Reference the exact layout intention for one source-qualified class. */
export function irClassTypeRef(classId: IrClassId, adapterName: string): IrTypeRef {
  const checkedClassId = requireNonEmpty(classId, "class type identity") as IrClassId;
  return typeRef(adapterName, {
    kind: "class",
    classId: checkedClassId,
    bindingId: createIrBindingId({ ownerId: checkedClassId, domain: "class", role: "layout" }),
  });
}
