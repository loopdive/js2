// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { asAllocSiteId, type IrFunction } from "../core/nodes.js";
import { currentFunctionStore, sameBytes } from "./function-stage.js";
import { flatBytes, flatData, NotFlat } from "./flat-data.js";
import { loweringTrace } from "../lowering/lowering-trace.js";
import type { IrProgramSourcePreparation } from "../prepared-program/program-source.js";
import { irString } from "../core/types.js";
import { preparedIrDataMismatch } from "../program/data.js";
import { numberFormatRadixSupportDeclarations } from "../program/formatter-support.js";
import type { IrSourceId } from "../../shared/contracts/ir-identity.js";

/** Only the body can be shared. Each program owns its declarations and allocation sites. */
export function radixTemplate(
  sourceId: IrSourceId,
  allocations: IrProgramSourcePreparation["allocations"],
): {
  declarations: ReturnType<typeof numberFormatRadixSupportDeclarations>;
  bodyFor: (text: string, build: () => IrFunction) => IrFunction;
} {
  const declarations = numberFormatRadixSupportDeclarations(sourceId);
  return {
    declarations,
    bodyFor: (text: string, build: () => IrFunction) => radixBody(declarations, allocations, text, build),
  };
}

// (#9375) The formatter comes from one compiler-owned source. Its IR refers to the current
// entry's support declarations and to newly minted string sites. Keep neither set of IDs.
const fields = {
  numbered: new Set(["unitId", "target", "resultType", "type", "alloc"]),
  repeated: new Set(["resultType"]),
};

function radixBody(
  declarations: ReturnType<typeof numberFormatRadixSupportDeclarations>,
  allocations: IrProgramSourcePreparation["allocations"],
  text: string,
  build: () => IrFunction,
) {
  const store = currentFunctionStore();
  if (!store || !allocations || loweringTrace.recording) return build();
  const key = new TextEncoder().encode("number-format-radix-v1:" + text);
  const base = allocations.size;
  const bindings: unknown[] = [
    declarations.ownerUnitId,
    declarations.scratch.type,
    ...declarations.kernels.map((k) => k.ref),
  ];
  const saved = store.read(key);
  const kept =
    saved &&
    (flatData(saved, fields, (n) => (n < bindings.length ? bindings[n] : asAllocSiteId(base + n - bindings.length))) as
      | [number, IrFunction]
      | undefined);
  if (kept && !preparedValidationEnabled()) {
    for (let i = 0; i < kept[0]; i++) allocations.fresh("string", irString);
    return kept[1];
  }
  const body = build();
  const snapshot = allocations.snapshot();
  if (
    snapshot.metadata.some((row) => row.id >= base) ||
    snapshot.entries
      .slice(base)
      .some(
        (row) =>
          row.state !== "live" ||
          row.site.kind !== "string" ||
          row.site.type.kind !== "string" ||
          row.site.origin !== undefined,
      )
  )
    return body;
  try {
    const bytes = flatBytes([allocations.size - base, body], fields, (_, field, value) => {
      if (field === "alloc" && typeof value === "number") {
        if (value < base || value >= allocations.size) throw new NotFlat("foreign allocation");
        return bindings.length + value - base;
      }
      if ((field === "target" && typeof value !== "number") || field === "unitId") {
        const index = bindings.indexOf(value);
        if (index < 0) throw new NotFlat("foreign binding");
        return index;
      }
      if (value && typeof value === "object" && "kind" in value && value.kind === "support-ref") {
        if (preparedIrDataMismatch(value, declarations.scratch.type) !== undefined)
          throw new NotFlat("foreign scratch type");
        return 1;
      }
      return undefined;
    });
    if (kept && !sameBytes(bytes, saved)) throw new Error("stored number formatter differs from fresh lowering");
    if (!kept) store.write(key, bytes);
  } catch (error) {
    if (!(error instanceof NotFlat)) throw error;
  }
  return body;
}
