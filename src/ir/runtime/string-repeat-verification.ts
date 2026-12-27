// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What `string.repeat` promises beside the types of its operands: its provider, and the proof of a counted repetition. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  IR_COUNTED_STRING_REPEAT_I32_MAX,
  IR_STRING_REPEAT_COUNTED_NATIVE_FN,
  IR_STRING_REPEAT_FN,
  irCountedStringRepeatFitsNativeKernel,
} from "../core/string-runtime.js";

export function stringRepeatProblems(
  instr: Extract<IrInstr, { kind: "string.repeat" }>,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
): string[] {
  const problems: string[] = [];
  if (instr.result === null || instr.resultType === null) problems.push("string.repeat must produce a string result");
  if (instr.alloc === undefined) problems.push("string.repeat must carry a string allocation site");
  if (!(["ascii", "utf8-guaranteed", "wtf16"] as readonly unknown[]).includes(instr.encodingEvidence))
    problems.push(`string.repeat has invalid encoding evidence ${String(instr.encodingEvidence)}`);
  const providerSymbol = instr.provider?.binding.kind === "intrinsic" ? instr.provider.binding.symbol : undefined;
  if (instr.provider && providerSymbol !== IR_STRING_REPEAT_FN && providerSymbol !== IR_STRING_REPEAT_COUNTED_NATIVE_FN)
    problems.push("string.repeat carries a non-canonical provider binding");
  const exactTripCount = instr.countedStringAppendTripCount;
  if (exactTripCount === undefined) {
    if (providerSymbol === IR_STRING_REPEAT_COUNTED_NATIVE_FN) {
      problems.push("string.repeat counted-native provider requires an exact counted trip-count proof");
    }
    return problems;
  }
  if (instr.countedStringAppendSite === undefined)
    problems.push("string.repeat counted trip-count proof requires counted-loop provenance");
  if (!Number.isSafeInteger(exactTripCount) || exactTripCount < 2 || exactTripCount > IR_COUNTED_STRING_REPEAT_I32_MAX)
    problems.push(`string.repeat has invalid counted trip-count proof ${String(exactTripCount)}`);
  const countDefinition = definitions.get(instr.count);
  if (
    countDefinition?.kind !== "const" ||
    countDefinition.value.kind !== "f64" ||
    !Object.is(countDefinition.value.value, exactTripCount)
  )
    problems.push("string.repeat counted trip-count proof does not match its exact f64 constant");
  const valueDefinition = definitions.get(instr.value);
  if (valueDefinition?.kind !== "string.const") {
    problems.push("string.repeat counted trip-count proof requires an exact string.const fragment");
  } else if (!irCountedStringRepeatFitsNativeKernel(exactTripCount, valueDefinition.value.length))
    problems.push("string.repeat counted trip-count proof exceeds the native result-length bound");
  return problems;
}
