// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) `process.exit` and `process.exitCode`. */
import { exitCommand } from "./exit-command.js";
import { refusal } from "./memory.js";

function __js2b_status(status: number): number {
  return status;
}

/** Describe an invalid type without coercing an object to a number. */
function receivedCode(value: unknown): string {
  if (typeof value === "object" && value !== null) {
    const name = value.constructor?.name;
    if (typeof name === "string" && name !== "") return `an instance of ${name}`;
    if (Object.getPrototypeOf(value) !== null) return "[Object]";
    return Object.keys(value).length ? "[Object: null prototype]" : "[Object: null prototype] {}";
  }
  if (typeof value === "function") return `function ${value.name}`;
  if (typeof value === "string") {
    const short = value.length > 28 ? value.slice(0, 25) + "..." : value;
    return `type string (${short.includes("'") ? JSON.stringify(short) : `'${short}'`})`;
  }
  const text = String(value) + (typeof value === "bigint" ? "n" : "");
  return `type ${typeof value} (${text})`;
}

function largeInteger(value: number): string {
  const digits = String(value);
  let end = digits.length;
  let suffix = "";
  while (end > (value < 0 ? 4 : 3)) {
    suffix = "_" + digits.slice(end - 3, end) + suffix;
    end -= 3;
  }
  return digits.slice(0, end) + suffix;
}

/** As in Node's bootstrap setter, validate before storing in the signed 32-bit exit field. */
function checkedCode(code: unknown): number | undefined {
  if (code === undefined || code === null) return undefined;
  const value = typeof code === "string" && code !== "" ? Number(code) : code;
  if (typeof value !== "number" || (typeof code === "string" && Number.isNaN(value))) {
    throw refusal(`The "code" argument must be of type number. Received ${receivedCode(code)}`);
  }
  if (!Number.isSafeInteger(value)) {
    const whole = Number.isInteger(value);
    const range = whole ? `>= ${Number.MIN_SAFE_INTEGER} && <= ${Number.MAX_SAFE_INTEGER}` : "an integer";
    throw refusal(
      `The value of "code" is out of range. It must be ${range}. Received ${whole ? largeInteger(value) : value}`,
      RangeError,
    );
  }
  return value | 0;
}

let held: number | undefined;
export const exitCode = (): number | undefined => held;

export function setExitCode(code: unknown): void {
  // An exact signed 32-bit value already satisfies the safe integer check. Normalize -0 as well.
  const value = typeof code === "number" && (code | 0) === code ? code | 0 : checkedCode(code);
  held = value;
  __js2b_status((value ?? 0) & 255);
}

export function exit(code?: unknown): never {
  // biome-ignore lint/style/noArguments: exit.length must be 1 and exit(undefined) must differ from exit().
  return exitCommand(arguments.length === 0 ? held : checkedCode(code));
}
