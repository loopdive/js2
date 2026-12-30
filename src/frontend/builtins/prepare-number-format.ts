// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { asAllocSiteId, type IrFunction } from "../../ir/core/nodes.js";
import { irString } from "../../ir/core/types.js";
import { currentFunctionStore, sameBytes } from "../../ir/function-objects/function-stage.js";
import { flatBytes, flatData, NotFlat } from "../../ir/function-objects/flat-data.js";
import { loweringTrace } from "../../ir/lowering/lowering-trace.js";
import { preparedIrDataMismatch } from "../../ir/program/data.js";
import type { IrProgramSourcePreparation } from "../../ir/prepared-program/program-source.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import { RuntimeManifestBuilder } from "../../ir/runtime/manifest.js";
import {
  nativeAsyncProviderMismatch,
  NUMBER_TO_STRING_RUNTIME_FEATURE,
} from "../../ir/runtime/native-async-callables.js";
import { numberFormatRadixSupportDeclarations } from "../../ir/program/formatter-support.js";
import {
  irNumberFormatDemandOwners,
  irRuntimeSupportOccurrences,
  type IrRuntimeSupport,
} from "../../ir/program/runtime-support.js";
import { numToStringRadixDef } from "../../stdlib/number-format.js";
import { buildSelfHostedIrBody } from "./build-ir.js";

/** Build the genuine radix body once, against the source preparation's allocation owner. */
export function prepareNumberFormatRuntimeSupport(
  source: Pick<IrProgramSourcePreparation, "inventory" | "ir" | "allocations">,
  policy: RuntimeManifestPolicy,
): IrRuntimeSupport | undefined {
  const demandOwners = irNumberFormatDemandOwners(source.ir.functions, source.inventory);
  if (demandOwners.length === 0) return undefined;
  if (policy.target !== "standalone") throw new Error("number-format support requires the standalone target");
  // Select the actual canonical provider before building or allocating support.
  const manifest = new RuntimeManifestBuilder(policy);
  manifest.requestFeature(NUMBER_TO_STRING_RUNTIME_FEATURE);
  manifest.freeze();
  const provider = manifest.resolveProvider(NUMBER_TO_STRING_RUNTIME_FEATURE);
  const mismatch = nativeAsyncProviderMismatch(provider);
  if (mismatch !== undefined) throw new Error(mismatch);
  const entries = source.inventory.sources.filter((entry) => entry.kind === "entry");
  if (entries.length !== 1) throw new Error("number-format support requires one entry source anchor");
  const sourceId = entries[0]!.id;
  if (source.allocations === undefined)
    throw new Error("number-format support requires the source allocation registry");
  const declarations = numberFormatRadixSupportDeclarations(sourceId);
  const definition = numToStringRadixDef(declarations.scratch.type);
  const body = radixBody(declarations, source.allocations, definition.source, () =>
    buildSelfHostedIrBody({
      definition,
      ownerUnitId: declarations.ownerUnitId,
      callees: new Map(
        declarations.kernels.map((kernel) => [
          kernel.ref.name,
          {
            target: kernel.ref,
            signature: { params: kernel.params, returnType: kernel.results[0] ?? null },
          },
        ]),
      ),
      allocRegistry: source.allocations,
    }),
  );
  const occurrences = irRuntimeSupportOccurrences(body);
  return {
    schema: "ir-runtime-support-v1",
    batches: [
      {
        kind: "number-format-radix-v1",
        sourceId,
        demandOwners,
        source: {
          definition: "numToStringRadixDef",
          functionName: "__sh_num_toString_radix",
          utf8Bytes: 1618,
          sha256: "7b13099fbed0a87079f92e9bddbf75959065ed28daf66d5ad344e0b240037dc6",
        },
        scratch: declarations.scratch,
        kernels: declarations.kernels,
        implementation: { declaration: declarations.implementation, body },
        calls: occurrences.calls,
        literals: occurrences.literals,
      },
    ],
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
