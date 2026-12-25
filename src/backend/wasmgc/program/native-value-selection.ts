// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { closureInvocationKind } from "../../../ir/core/closure-invocation-callables.js";
import type { IrInstr } from "../../../ir/core/nodes.js";
import type { NativeRealmDescription } from "../../../ir/program/native-realm-requirements.js";
import {
  nativeStringsReachCarrier,
  type NativeStringValueDemands,
} from "../../../ir/program/native-string-value-demands.js";
import { BIGINT_ID, REGEXP_MATCH_CONTRACTS } from "../../../runtime/contracts/native-realm-catalog.js";
import type { NativeRegExpLiteralProgram } from "../../../runtime/contracts/regexp-bytecode.js";
import { selectNativeDynamicValues, type NativeDynamicValueSelection } from "../resources/native-dynamic-values.js";
import { nativeRealmNeedsToBoolean } from "../resources/native-source-objects.js";
import { demandsGeneratorFrames } from "./native-generator-frames.js";
import type { NativeBooleanSelection } from "./native-primitive-boundary-abi.js";

/** (#8682) The value resources a program selects, whatever the number and the places of its uses. */
interface NativeValueSelection {
  /** The number boundary: its box, its predicate and its reader. Calls, Booleans and dynamic values imply it. */
  readonly numbers: boolean;
  readonly booleans?: NativeBooleanSelection;
  readonly dynamicValues?: NativeDynamicValueSelection;
  readonly equality: boolean;
  /** The length of a string is read, which the program may have computed without any literal. */
  readonly lengths: boolean;
  /** A closure is called, so the TypeError of a value that is not callable has its text. */
  readonly calls: boolean;
  readonly generatorFrames: boolean;
  /** The table of the RegExp carrier, empty where only a realm operation needs the carrier. */
  readonly regexpPrograms?: readonly NativeRegExpLiteralProgram[];
}

/**
 * The realm contracts that read a RegExp object's matcher, so need the VM even where no literal survives, and (#7699)
 * the construction, whose matcher is the literal table's carrier.
 */
const REGEXP_MATCHING: ReadonlySet<string> = new Set([
  "js.object.is-regexp",
  "js.object.construct-regexp",
  "js.object.regexp-adopt-matcher",
  "js.object.regexp-global",
  ...REGEXP_MATCH_CONTRACTS,
]);

const callsClosure = (instruction: IrInstr): boolean =>
  instruction.kind === "call" &&
  instruction.target.binding.kind === "intrinsic" &&
  closureInvocationKind(instruction.target.binding.symbol) !== undefined;

function needsNumbers(instruction: IrInstr): boolean {
  if (instruction.kind !== "intrinsic") return false;
  // (#7354 Ty) the number `typeof` test is the value resources' own predicate.
  if (instruction.id === "js.number.unbox" || instruction.id === "js.value.is_number") return true;
  return (
    instruction.id === "js.number.box" &&
    instruction.provider?.kind === "callable" &&
    instruction.provider.target.binding.kind === "runtime" &&
    instruction.provider.target.binding.symbol === "__box_number"
  );
}

/** Whether the demand at `occurrence` is one of the projection, which is what a backend lowers. */
export const isProjected = (demands: NativeStringValueDemands, occurrence: number): boolean =>
  demands.buffers[demands.occurrences[occurrence]!.bufferIndex]!.view === "projection";

/**
 * The programs of the RegExp literals. (#8759) A library and a program on top of it share one search, which cannot call
 * a function for the literals of either, so the interpreter runs them all.
 */
const literalPrograms = ({ runtimeSupport, wholeRuntime }: NativeStringValueDemands["program"]) =>
  runtimeSupport?.regexpLiterals?.rows.map(({ program }) =>
    wholeRuntime ? Object.freeze({ ...program, interpreted: true as const }) : program,
  );

/** `invokes`: the program has requirements of invocation, which it can have without calling a closure itself. */
export function selectNativeValueResources(
  demands: NativeStringValueDemands,
  booleans: NativeBooleanSelection | undefined,
  invokes: boolean,
  realm: Pick<NativeRealmDescription, "features" | "intrinsics"> = { features: [], intrinsics: [] },
): NativeValueSelection {
  const executable = demands.occurrences
    .filter((_, occurrence) => isProjected(demands, occurrence))
    .map((row) => row.instruction);
  const performs = (kind: "string.eq" | "string.len") => executable.some((instruction) => instruction.kind === kind);
  const calls = invokes || executable.some(callsClosure);
  const generatorFrames = demandsGeneratorFrames(demands);
  const dynamicValues = selectNativeDynamicValues(
    executable.filter((instruction) => instruction.kind === "intrinsic"),
    nativeStringsReachCarrier(demands),
    {
      undefinedValue: generatorFrames,
      toBoolean: nativeRealmNeedsToBoolean(realm.intrinsics, realm.features),
      bigInts: realm.intrinsics.includes(BIGINT_ID),
    },
    demands.program.wholeRuntime,
  );
  // A refused source body can leave live brand tests and matching code without any constructor selector.
  const regexpPrograms =
    literalPrograms(demands.program) ??
    (realm.features.some((feature) => REGEXP_MATCHING.has(feature)) ? [] : undefined);
  return {
    numbers: calls || !!booleans || !!dynamicValues || executable.some(needsNumbers),
    ...(booleans ? { booleans } : {}),
    ...(dynamicValues ? { dynamicValues } : {}),
    equality: !!dynamicValues?.strictEqStrings || performs("string.eq"),
    lengths: performs("string.len"),
    calls,
    generatorFrames,
    ...(regexpPrograms ? { regexpPrograms } : {}),
  };
}
