// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { getterRequirements } from "./native-getter-invocation-fixture.js";
import type { PreparedIrProgram } from "../../src/ir/program/prepared-contracts.js";
import { createEmptyModule } from "../../src/ir/types.js";
import { PhysicalModuleReservations, type FunctionReservation } from "../../src/wasm/physical/module-reservations.js";
import { collectNativeStringValueDemands } from "../../src/ir/program/native-string-value-demands.js";
import { deriveNativeValueResourcePlan } from "../../src/ir/program/native-value-resources.js";
import { deriveNativeVectorResourcePlan } from "../../src/ir/program/native-vector-resources.js";
import { reserveNativeVectorTypes } from "../../src/backend/wasmgc/resources/native-vectors.js";
import { reserveNativeStringLiteralTypes } from "../../src/backend/wasmgc/resources/native-string-literals.js";
import {
  planNativeStringValuePhysical,
  reserveNativeStringValueResources,
} from "../../src/backend/wasmgc/program/native-string-values.js";
import { reserveNativeInvocationResources } from "../../src/backend/wasmgc/resources/native-invocation.js";
import { beginNativeSourceClosureEmission } from "../../src/ir/prepared-program/program-native-invocation.js";
import { irUnitCallableBindingId } from "../../src/ir/core/callable-bindings.js";
import type { IrUnitId } from "../../src/shared/contracts/ir-identity.js";
import type { ValType } from "../../src/wasm/model/instructions.js";

/** Genuine producer demands select every value/string/Boolean dependency. */
export function getterResourceFixture(program: PreparedIrProgram) {
  const input = getterRequirements(program);
  if (!input.invocation) throw new Error("missing actual getter invocation");
  const demands = collectNativeStringValueDemands(program, input.projection);
  const selected = planNativeStringValuePhysical(
    demands,
    { representation: "native-string", utf8Storage: false },
    input.invocation,
  );
  if (selected.kind !== "planned") throw new Error(JSON.stringify(selected));
  const valuePlan = deriveNativeValueResourcePlan(program, input.projection, "native-string");
  const resourceInput = {
    demands,
    plan: selected.plan,
    valueRequirements: valuePlan,
    invocationRequirements: input.invocation,
  };
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  const types = reserveNativeStringLiteralTypes(tx, selected.plan.key, false);
  const resources = reserveNativeStringValueResources(tx, resourceInput, types);
  if (!resources.number) throw new Error("getter missed its actual value owner");
  const { values, flatten, scanner, dependencies: valueDependencies, booleanBoxes } = resources.number;
  const vectorPlan = deriveNativeVectorResourcePlan({
    functions: input.projection.prepared.functions,
    abiEntries: program.abi.entries,
    policy: input.projection.prepared.manifest.policy,
    providers: input.projection.prepared.manifest.providers,
    backend: "wasmgc",
    target: "standalone",
  });
  const vectors = reserveNativeVectorTypes(tx, vectorPlan);
  const sourceOwner = beginNativeSourceClosureEmission(tx, input.source, { vectors, vectorPlan });
  const dependencies = {
    source: sourceOwner.types,
    values,
    valuePlan,
    valueDependencies,
    strings: resources.strings,
    vectors,
    vectorPlan,
    ...(booleanBoxes ? { booleanBoxes } : {}),
  };
  const pack = reserveNativeInvocationResources(tx, input.invocation, dependencies);
  const slots = new Map<IrUnitId, FunctionReservation>();
  const signatures = new Map<IrUnitId, { params: ValType[]; results: ValType[] }>();
  for (const unit of input.source.units) {
    const shape = input.source.shapes.find((row) => row.id === unit.shapeId)!;
    const binding = sourceOwner.types.closures.signatures.find((row) => row.id === shape.signatureId)!.binding;
    const signature = {
      params: [{ kind: "ref" as const, typeIdx: binding.liftedSelfTypeIndex }, ...binding.info.paramTypes],
      results: binding.info.returnType ? [binding.info.returnType] : [],
    };
    const fn = input.projection.prepared.functions.find((row) => row.unitId === unit.unitId)!;
    slots.set(unit.unitId, tx.reserveFunction(irUnitCallableBindingId(unit.unitId), fn.name, signature));
    signatures.set(unit.unitId, signature);
  }
  const exception = tx.reserveTag(
    "getter-resource:exception",
    { params: [{ kind: "externref" }], results: [] },
    { kind: "defined", name: "__exn" },
  );
  return {
    ...input,
    invocation: input.invocation,
    module,
    tx,
    resources,
    resourceInput,
    strings: resources.strings,
    values,
    flatten,
    scanner,
    valueDependencies,
    sourceOwner,
    dependencies,
    pack,
    slots,
    signatures,
    exception,
  };
}
