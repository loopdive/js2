// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NATIVE_STRING_MAX_LENGTH } from "../shared/contracts/longest-string.js";
import {
  TEXT_CALL_TYPES,
  TEXT_CALLS,
  VALUE_BRIDGE_PREFIX,
  VALUES_BEGIN,
  VALUES_END,
} from "../shared/contracts/value-bridge-abi.js";
import { ADDRESS_CALL } from "../shared/contracts/text-copy-abi.js";

// Only this generated module may reference the compiler's internal string operations.
const moduleName = VALUE_BRIDGE_PREFIX + "text_input";
export const textModule = {
  [moduleName + ".ts"]: `
${TEXT_CALL_TYPES}
function ${ADDRESS_CALL}(text) { return 0; }
let pending: any;
export function allocateText(n: number): number {
  pending = ${TEXT_CALLS.create}(+n);
  return ${ADDRESS_CALL}(pending);
}
export function takeText(): any {
  const value = pending;
  pending = undefined;
  return value;
}
`,
};

/** The block and contiguous input exports can feed the same parser. */
export function textInputDriver(buffer = 'const runtimeInputBuffer: any = { source: "" };') {
  return `
import { allocateText, takeText } from "./${moduleName}.js";
${buffer}
export function ${VALUES_BEGIN}(): void {}
export function reserveText(n: number): number {
  if (!(n >= 0 && n <= ${NATIVE_STRING_MAX_LENGTH} && (n | 0) === n)) return -1;
  return allocateText(n);
}
export function ${VALUES_END}(from: number): void {
  runtimeInputBuffer.source = takeText();
}
`;
}

export const textDriver = textInputDriver();
export const textFunctions = [VALUES_BEGIN, "reserveText", VALUES_END] as const;

// No calls into the program between allocation and memcpy. Reacquire memory after possible growth.
export const textHost = String.raw`
void js2_${VALUES_BEGIN}(void), js2_${VALUES_END}(double);
double js2_reserveText(double);
static void pass_text(const u16 *data, size_t count) {
  if (count > ${NATIVE_STRING_MAX_LENGTH} || !js2_memory_count) trap("invalid input length or missing memory");
  js2_${VALUES_BEGIN}();
  double offset = js2_reserveText((double)count);
  memory *m = js2_memories[0];
  if (!(offset >= 0 && offset <= UINT32_MAX) || offset != (u32)offset || ((u32)offset & 1))
    trap("invalid string address");
  u64 length = count * sizeof *data;
  if ((u64)offset + length > (u64)m->pages * PAGE) trap("string outside linear memory");
  if (length) memcpy(m->base + (u32)offset, data, length);
  js2_${VALUES_END}(0);
}
`;
