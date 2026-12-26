// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8932) Values across the exports of a standalone module, as a source prelude.
 *
 * A standalone module imports nothing, so JavaScript can neither hand its
 * exports a string nor look inside a returned GC object. When an export's
 * signature needs that, the entry file gets extra exports appended: readers and
 * builders that carry one number per call, and a wrapper per such export that
 * takes and returns `any`. `src/runtime/value-bridge.ts` drives them from
 * `wrapExports`. A module whose exports carry only numbers, booleans and
 * BigInts stays unchanged.
 *
 * Appending after the user's text keeps every source position.
 */
import { VALUE_BRIDGE_PREFIX as B } from "./shared/contracts/value-bridge-abi.js";
import { type ParamType, type PreludeTarget, valueHelpers } from "./value-bridge-helpers.js";
import { type BridgedExport, CONVERTED } from "./value-bridge-exports.js";

/** The wrapper's name for an argument; the prefix keeps it from hiding a function of the program. */
function argument(index: number): string {
  return `${B}a${index}`;
}

/** Calls the export with only what the caller passed, so that defaults apply and `arguments.length` is right. */
function forward(target: BridgedExport, args: readonly string[]): string {
  let calls = "";
  for (let count = target.required; count < args.length; count++) {
    if (args[count]!.startsWith("...")) break;
    calls += `if (${B}argc <= ${count}) return ${target.localName}(${args.slice(0, count).join(", ")}); `;
  }
  return `${calls}return ${target.localName}(${args.join(", ")});`;
}

/** Wrappers that take and return `any`, with the helpers that carry it. */
export function valuePrelude(targets: readonly BridgedExport[], prelude: PreludeTarget): string {
  let text = `${valueHelpers(prelude)}let ${B}threw = 0;\n`;
  text += prelude.helper("take_threw", {}, "number", `const t = ${B}threw; ${B}threw = 0; return t;`);
  // An `any` passed straight into a union parameter keeps only its string or object side;
  // a record field of that type keeps the value's own type, and `undefined` apart from NaN.
  const unions: string[] = [];
  const slot = (union: string, value: string): string => {
    if (!unions.includes(union)) unions.push(union);
    return `${B}slot_${unions.indexOf(union)}(${value}).v as ${union}`;
  };
  for (const target of targets) {
    const params: Record<string, ParamType> = { [`${B}argc`]: "number" };
    const args = target.slots.map((union, index) => {
      const name = argument(index);
      params[name] = "any";
      if (target.hasRest && index === target.slots.length - 1) return `...${name}`;
      if (union === CONVERTED.number || union === CONVERTED.string) return `${B}${union}(${name})`;
      return union ? slot(union, name) : name;
    });
    const checks = target.typedArrays.map((type, index) => {
      if (type === undefined) return "";
      const name = argument(index);
      return (
        `if (${name} !== undefined && !ArrayBuffer.isView(${name}) && !Array.isArray(${name})) ` +
        `throw new TypeError("Argument ${index + 1} must be a ${type}"); `
      );
    });
    const body = `try { ${checks.join("")}${forward(target, args)} } catch (e) { ${B}threw = 1; return e; }`;
    text += prelude.helper(
      `${target.hasRest ? "rest" : "call"}_${target.result}_${target.exportName}`,
      params,
      "any",
      body,
    );
  }
  for (const target of targets.filter(({ plainNumbers }) => plainNumbers)) text += plainNumberForm(target, prelude);
  unions.forEach((union, index) => {
    const record = `{ v?: ${union} }`;
    text += `function ${B}slot_${index}(v: any): ${record} { const o: any = {}; o.v = v; const r: ${record} = o; return r; }\n`;
  });
  return text;
}

function plainNumberForm(target: BridgedExport, prelude: PreludeTarget): string {
  const names = target.slots.map((_, index) => argument(index));
  const args = names.map((name, index) => (target.slots[index] ? name : `${B}from_number(${name})`));
  return prelude.helper(
    `plain_${target.exportName}`,
    Object.fromEntries(names.map((name) => [name, "number"] as const)),
    "number",
    `return ${B}number(${target.localName}(${args.join(", ")}));`,
  );
}
