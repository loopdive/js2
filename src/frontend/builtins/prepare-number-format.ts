// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrProgramSourcePreparation } from "../../ir/prepared-program/program-source.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import { RuntimeManifestBuilder } from "../../ir/runtime/manifest.js";
import {
  nativeAsyncProviderMismatch,
  NUMBER_TO_STRING_RUNTIME_FEATURE,
} from "../../ir/runtime/native-async-callables.js";
import { radixTemplate } from "../../ir/function-objects/formatter-body.js";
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
  const { declarations, bodyFor } = radixTemplate(sourceId, source.allocations);
  const definition = numToStringRadixDef(declarations.scratch.type);
  const body = bodyFor(definition.source, () =>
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
