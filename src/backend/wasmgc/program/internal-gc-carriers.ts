// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forgettingCode, seek } from "../../../wasm/physical/code-columns.js";
import {
  type Packed,
  type PackedCode,
  packInto,
  packModule,
  stepsInColumns,
  unpackModule,
} from "../../../wasm/physical/packed-code.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { atPosition, SOURCE_POS, type ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  InvocationContextSlots,
  LiteralStringEqualitySlots,
  RealmCopySlots,
} from "../../../wasm/model/module-records.js";
import { closedScalarInterface, type JavaScriptReadModule } from "./closed-projection.js";
import { liftInvocationContext } from "./invocation-context.js";
import { copyRealms } from "./realm-copies.js";
import type { PropertyReadTrainingRequest } from "./property-read-profile.js";
import { profileOwnDataReads } from "./inline-own-data-read.js";
import { specializeNumberRegions } from "./number-regions.js";
import { fusePropertyReads, registeredPropertyReadSlots } from "./fused-property-read.js";
import { outlineFailureArms, outlineRelationalMissArms } from "./cold-branches.js";
import { literalEqualities } from "./literal-string-equality.js";
import { retypeCode, retypeDefinition, TYPED_BLOCKS } from "./retype-module.js";
import { functionValues, keepsTypeIdentities } from "./type-identities.js";
import { replaceTailFrames } from "./tail-frames.js";
import { fuseBoundTypeTests } from "./bound-type-tests.js";
import { projectMethodSubtypes } from "./method-subtypes.js";
import { outlineTypeErrorThrows } from "./type-error-throws.js";
import { registeredI31Difference, registeredNumberSlots } from "./number-projection.js";
import { readStringMethodsFromCells } from "./string-method-cells.js";
import { keepSmallIntegers } from "./small-integers.js";
import { applyTruthinessProfile, hasTruthinessProfile } from "./truthiness-profile.js";
import { preparedCallTargets, preparedGuardedCallHeat } from "./call-target-profile.js";
import { carryRealmState } from "./realm-state.js";
import { carryLocalReferenceFacts } from "./local-reference-facts.js";
import { populateLiteralTables } from "./literal-tables.js";
import { postponeFunctionObjects } from "./pending-function-objects.js";
import { markBuiltinReads, readBuiltinsInPlace, registeredBuiltinRealm } from "./builtin-singleton-reads.js";

/** (#9375) Registrations used by the closed passes in addition to the module itself.
 * Profiles and copies of realms require their own work on each compilation. */
export function closedPassInputs({ types, realmCopies }: ClosedProjection): readonly unknown[] | undefined {
  if (realmCopies || preparedCallTargets(types) || preparedGuardedCallHeat(types) || hasTruthinessProfile(types))
    return;
  return [registeredBuiltinRealm(types), registeredPropertyReadSlots(types), registeredNumberSlots(types)];
}

type ClosedProjection = JavaScriptReadModule & {
  invocationContext?: InvocationContextSlots;
  literalStringEquality?: LiteralStringEqualitySlots;
  realmCopies?: RealmCopySlots;
};

/**
 * The passes over a whole program, before its backend decides how objects are stored; proper tail calls (#8731) come last.
 * They answer the code in columns, with the positions of its instructions if `keepsPositions`.
 */
export function finalizeInternalGcProgram<M extends ClosedProjection>(
  program: M,
  keepsPositions: boolean,
  profiling?: PropertyReadTrainingRequest<Packed<M>>,
  options: PassOptions = {},
): Packed<M> {
  return forgettingCode(() => runPasses(program, keepsPositions, profiling, options));
}

/**
 * (#10013) For a program that gets no other pass, what its results depend on: its realms, and proper tail calls. `code`
 * gets its bodies; one that has those of its library already spares packing them again.
 */
export const finalizeWithoutPasses = <M extends ClosedProjection>(program: M, code: PackedCode): Packed<M> =>
  forgettingCode(() => replaceTailFrames(packInto(code, copyRealms(program))));

interface PassOptions {
  readonly compactRecordParentCache?: boolean;
  readonly backend?: "linear" | "wasmgc";
}

function runPasses<M extends ClosedProjection>(
  program: M,
  keepsPositions: boolean,
  request: PropertyReadTrainingRequest<Packed<M>> | undefined,
  { compactRecordParentCache = false, backend }: PassOptions,
): Packed<M> {
  const pack = (module: M) => packModule(module, keepsPositions, "neutral");
  const mod = copyRealms(program);
  const closed = internalGcCarriers(mod);
  if (closed === mod) {
    const complete = replaceTailFrames(pack(mod));
    if (!request) return complete;
    const profiling = { ...request, fingerprint: (baseline: M) => request.fingerprint(pack(baseline)) };
    return pack(profileOwnDataReads(unpackModule<M>(complete), profiling));
  }
  const targetProfile = preparedCallTargets(mod.types);
  const realm = registeredBuiltinRealm(mod.types);
  const populate = (module: Packed<M>) => {
    const reads = realm ? readBuiltinsInPlace(module, realm, closed.functions) : module;
    return realm?.literals ? populateLiteralTables(reads, realm.literals, realm.program) : reads;
  };
  const finish = (literals: Packed<M>) => {
    const physical = fuseBoundTypeTests(projectMethodSubtypes(literals));
    const facts = carryLocalReferenceFacts(realm ? carryRealmState(physical, realm) : physical);
    const module = hasTruthinessProfile(mod.types) ? pack(applyTruthinessProfile(mod, unpackModule<M>(facts))) : facts;
    return replaceTailFrames(realm?.functionObjects ? postponeFunctionObjects(module, realm.functionObjects) : module);
  };
  const training = request && {
    ...request,
    fingerprint: (baseline: Packed<M>) => request.fingerprint(finish(baseline)),
  };
  const projected = fusePropertyReads(
    mod,
    liftInvocationContext(realm ? markBuiltinReads(closed, realm) : closed, targetProfile),
    pack,
    populate,
    training,
    (fused, onProject) =>
      stepsInColumns(fused, (packed) => {
        const cold = outlineTypeErrorThrows(outlineFailureArms(packed), mod.invocationContext?.typeError);
        const numbers = specializeNumberRegions(mod, keepSmallIntegers(mod, cold), onProject);
        return outlineRelationalMissArms(numbers, registeredI31Difference(mod.types));
      }),
    compactRecordParentCache,
    targetProfile?.size || targetProfile?.callbackTraining ? targetProfile : undefined,
    // Profiled method inlining may introduce type-indexed blocks with multiple results.
    // Linear cannot lower them. Keep the separately authenticated callback targets above.
    backend === "linear" ? undefined : preparedGuardedCallHeat(mod.types),
  );
  // Last, because the passes above find the reads of methods by their calls.
  return finish(readStringMethodsFromCells(projected, realm?.stringMethods));
}

const ANY: ValType = { kind: "anyref" };

/**
 * Reads the integer that a boolean test would only take out of its box. The input can be any value, while the result
 * of ToBoolean is always 0 or 1.
 */
function booleanTests(mod: ClosedProjection) {
  const demand = mod.invocationContext?.booleanDemand;
  if (!demand) return;
  const calls = directCallMatcher(mod);
  const check = physicalFunctionIndex(mod, demand.check);
  const box = physicalFunctionIndex(mod, demand.box);
  const fuse = (op: NeutralInstr, out: NeutralInstr[]): boolean => {
    const boxed = out.at(-1);
    if (!boxed || !calls(op, check) || !calls(boxed, box)) return false;
    out.pop();
    for (const { [SOURCE_POS]: position } of [boxed, op])
      out.push(atPosition<NeutralInstr>({ op: "i32.eqz" }, position));
    return true;
  };
  return { check, fuse };
}

/** Project a closed Prepared Standalone module's extern carrier onto the GC hierarchy at emission.
 * An internal, unexported exception tag cannot be supplied to Exception.getArg outside the module.
 * What keeps the original model says `closedScalarInterface`. Preserve producer-owned instructions
 * and sharing between nested bodies.
 */
export function internalGcCarriers<M extends ClosedProjection>(mod: M): M {
  const boundary = closedScalarInterface(mod);
  if (!boundary) return mod;
  const { flat, publicTypes } = boundary;

  let eligible = true,
    conversions = 0;
  const value = (t: ValType): ValType => {
    if (t.kind === "ref_extern" || ((t.kind === "ref" || t.kind === "ref_null") && t.typeIdx < 0)) eligible = false; // Preserve non-null extern signatures.
    return t.kind === "externref" ? ANY : t;
  };
  const types = mod.types.map((type) => retypeDefinition(type, value));
  if (!eligible) return mod;
  const tests = booleanTests(mod);
  const literals = literalEqualities(mod, flat);
  const replaced = seek([...TYPED_BLOCKS, "value.from_object", "value.to_object", "value.null"], mod, {
    calls: [tests?.check, ...(literals?.equalities ?? [])],
  });
  const code = retypeCode(mod, value, replaced, (op, out) => {
    if (op.op === "value.from_object" || op.op === "value.to_object") conversions++;
    // eqref is a subtype of anyref and has the same null value.
    else if (op.op === "value.null") out.push({ op: "object.null", type: COMPARABLE_OBJECT });
    else if (!tests?.fuse(op, out) && !literals?.fuse(op, out)) out.push(op);
  });
  if (!eligible || !conversions || !keepsTypeIdentities(mod, functionValues(mod), types, publicTypes)) return mod;
  if (literals) {
    types.push(...literals.types);
    code.functions.push(...literals.functions);
  }
  return { ...mod, types, ...code };
}
