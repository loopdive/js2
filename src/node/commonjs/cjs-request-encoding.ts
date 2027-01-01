// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { globalName } from "./cjs-request-builders.js";
import { ts } from "../../ts-api.js";

/** Only predict names. The original expression still runs, and the loader
 * checks the actual result even if the global function has been replaced. */
export function encodedNames(
  member: string | undefined,
  object: ts.Expression,
  args: string[][],
  values: (node: ts.Expression) => readonly string[] | undefined,
) {
  if (!args.every((row) => row.length === 1)) return;
  if (member === "stringify" && globalName(object, "JSON")) return args.map(([value]) => JSON.stringify(value));
  if (!member && globalName(object, "encodeURIComponent")) {
    try {
      return args.map(([value]) => encodeURIComponent(value!));
    } catch {
      return;
    }
  }
  if (member !== "toString" || !ts.isCallExpression(object) || object.arguments.length !== 1) return;
  const from = object.expression;
  if (!ts.isPropertyAccessExpression(from) || from.name.text !== "from" || !globalName(from.expression, "Buffer"))
    return;
  if (args.every(([encoding]) => encoding === "base64"))
    return values(object.arguments[0]!)?.map((text) =>
      btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join("")),
    );
}
