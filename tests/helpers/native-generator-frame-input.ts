// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7886: planner input for a native generator frame from a source plan with a synthetic ABI. (#7874) The owner's
// callable contract carries the plan's generator ABI, as the Prepared program's does; the end-to-end programs are in
// tests/issue-7874-prepared-generator-admission.test.ts.
import ts from "typescript";
import { analyzeSource } from "../../src/checker/index.js";
import { lowerFunctionAstToIr } from "../../src/ir/from-ast.js";
import { generatorLoweringOption } from "../../src/ir/async/generator-selection.js";
import { GENERATOR_SUSPENSION, prepareLinearSuspendingIrFunction } from "../../src/ir/async/async-linear-prepare.js";
import { legalizeDynamicValues } from "../../src/ir/program/dynamic-value-legalization.js";
import { AllocSiteRegistry } from "../../src/ir/analysis/alloc-registry.js";
import type { IrAsyncPlan } from "../../src/ir/core/async-plan.js";
import type { IrFunction, IrInstr } from "../../src/ir/core/nodes.js";
import { irVal } from "../../src/ir/core/types.js";
import { asValueId } from "../../src/ir/nodes.js";
import { preparedIrCallableSignature } from "../../src/ir/program/abi-signatures.js";
import { callablePlanAbi } from "../../src/ir/program/callable-results.js";
import { prepareWholeIrProgram } from "../../src/ir/prepared-program/program-preparation.js";
import type { PreparedIrProgram } from "../../src/ir/prepared-program/program.js";
import type { PreparedNativeFrameInput } from "../../src/ir/program/prepared-async-frame-contracts.js";
import type { PreparedIrFunction } from "../../src/ir/runtime/contracts/prepared.js";
import type { IrFuncRef } from "../../src/ir/core/value-references.js";
import { requireProgram, sourceInput } from "./typed-program-fixtures.js";
import { adapterRuntime } from "./prepared-frame-emission-fixtures.js";
import { TEST_GENERATOR_HOME } from "./generator-home.js";

const policy = {
  backend: "wasmgc",
  target: "standalone",
  stringConst: { storage: "native" },
  stringConcat: { concat: "native" },
  numberBoundary: { box: "native", unbox: "native" },
} as const;
const F64 = irVal({ kind: "f64" });
const EXTERNREF = irVal({ kind: "externref" });

/** The ABI donor: `run(seed: number)` owns the generator; `helper` lends a callable row, retyped to `(externref) → f64`. */
const DONOR =
  "function helper(x:number):number{return x*2;} export async function run(seed:number):Promise<number>{const a=await seed; return helper(a);}";

function donorProgram(): PreparedIrProgram {
  const saved = process.env.JS2WASM_IR_GVN;
  process.env.JS2WASM_IR_GVN = "0";
  try {
    return requireProgram(prepareWholeIrProgram({ ...sourceInput({ "./entry.ts": DONOR }), policy }));
  } finally {
    if (saved === undefined) Reflect.deleteProperty(process.env, "JS2WASM_IR_GVN");
    else process.env.JS2WASM_IR_GVN = saved;
  }
}

/**
 * The synthetic ABI and the owner. `run`'s entry drops its Promise (`generatorFrameInput` gives it the plan's
 * generator ABI); `helper`'s row becomes `(externref) → f64`, the callee a synthetic plan calls through `helper`.
 */
export function generatorFrameAbi() {
  const program = donorProgram();
  const run = program.runtime[0]!.prepared.functions.find((f) => f.name === "run")!;
  const abiEntries = program.abi.entries.map((row) => {
    if (row.contract.kind !== "callable") return row;
    if (row.plan.displayName === "helper" && row.plan.intent.kind === "callable") {
      const params = [EXTERNREF];
      const signature = preparedIrCallableSignature(params, row.contract.results);
      return {
        ...row,
        plan: { ...row.plan, intent: { ...row.plan.intent, signature } },
        contract: { ...row.contract, params },
      };
    }
    const { promise: _promise, ...contract } = row.contract;
    return { ...row, contract };
  });
  const helper = abiEntries.find((row) => row.plan.displayName === "helper")!.contract;
  if (helper.kind !== "callable") throw new Error("donor helper is not callable");
  return {
    run,
    helper: helper.ref as IrFuncRef,
    base: {
      backend: "wasmgc" as const,
      target: "standalone" as const,
      abiEntries,
      anchor: program.inventory.sources.find((s) => s.kind === "entry")!,
      declarationOrderStart: Math.max(...program.abi.entries.map((row) => row.plan.order.declarationOrder)) + 1,
    },
  };
}

/**
 * The planner input for `plan`, owned by `run` under the synthetic ABI and attached on `target`. `main` is the
 * producer's function; a synthetic plan gets a generator `run(seed: number)` whose parameter is value 0.
 */
export function generatorFrameInput(
  abi: ReturnType<typeof generatorFrameAbi>,
  plan: IrAsyncPlan,
  main: PreparedIrFunction = {
    ...abi.run,
    funcKind: "generator",
    params: [{ value: asValueId(0), type: F64, name: "seed" }],
  },
  target: "standalone" | "host" = "standalone",
): PreparedNativeFrameInput {
  const fn = { ...abi.run, ...main, name: abi.run.name, unitId: abi.run.unitId, asyncPlan: plan };
  const abiEntries = abi.base.abiEntries.map((row) =>
    row.plan.displayName === abi.run.name && row.contract.kind === "callable"
      ? { ...row, contract: { ...row.contract, ...callablePlanAbi(plan) } }
      : row,
  );
  return { ...abi.base, abiEntries, target, fn: { ...fn, asyncRuntime: adapterRuntime(plan, target) } };
}

/**
 * A source generator's plan, from the body unit `lowerFunctionAstToIr` lifts with the generator lowering option
 * (#8125), legalized by the lane's `legalizeDynamicValues`. The body unit owns `run`'s plan under `run`'s identity.
 */
export function sourceGeneratorPlan(
  abi: ReturnType<typeof generatorFrameAbi>,
  source: string,
): { readonly main: PreparedIrFunction; readonly plan: IrAsyncPlan } | null {
  const decl = analyzeSource(source).sourceFile.statements.find(ts.isFunctionDeclaration)!;
  const body = lowerFunctionAstToIr(decl, {
    ownerUnitId: abi.run.unitId,
    paramTypeOverrides: [F64],
    ...generatorLoweringOption(true),
    ownFunctionObject: TEST_GENERATOR_HOME,
  }).lifted.find((unit) => unit.funcKind === "generator")!;
  const owned = withoutFunctionObjectParameter({ ...body, unitId: abi.run.unitId, name: abi.run.name });
  const prepared = prepareLinearSuspendingIrFunction(
    legalizeDynamicValues(owned, new AllocSiteRegistry()),
    GENERATOR_SUSPENSION,
  );
  return prepared && { main: prepared.main, plan: prepared.main.asyncPlan! };
}

/**
 * (#8038) The start suspend hands out the generator's function object, the body unit's first parameter. A lone
 * plan's `run(seed)` has no function object, so `undefined` stands in: the kernel's creation ignores it.
 */
function withoutFunctionObjectParameter(body: IrFunction): IrFunction {
  const [functionObject, ...params] = body.params;
  const [entry, ...blocks] = body.blocks;
  const stand: IrInstr = {
    kind: "const",
    value: { kind: "undefined" },
    result: functionObject!.value,
    resultType: functionObject!.type,
  };
  return { ...body, params, blocks: [{ ...entry!, instrs: [stand, ...entry!.instrs] }, ...blocks] };
}
