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
import type { MultiTypedAST } from "./checker/index.js";
import type { DtsEntrypointSeeds } from "./checker/dts-entrypoint-seeds.js";
import type { CompileOptions } from "./index.js";
import { VALUE_BRIDGE_PREFIX as B } from "./shared/contracts/value-bridge-abi.js";
import { requestedCompileTarget } from "./target-profile.js";
import type { ts } from "./ts-api.js";
import {
  type ParamType,
  type PreludeTarget,
  preludeTarget,
  textHelpers,
  valueHelpers,
} from "./value-bridge-helpers.js";
import { type BridgedExport, bridgedExports, CONVERTED } from "./value-bridge-exports.js";

/** Only a standalone module that JavaScript calls directly gets the bridge. */
function valueBridgeRequested(options: CompileOptions): boolean {
  return (
    requestedCompileTarget(options) === "standalone" &&
    (options.hostBridge ?? "auto") === "auto" &&
    options.exportsConsumedByWasm !== true
  );
}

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

/** A user's `throw`, and the built-ins that reject a string, a number or a boolean. */
const MAY_THROW =
  /\bthrow\b|\bJSON\.parse\b|\b(?:repeat|toFixed|toPrecision|toExponential|normalize|fromCodePoint)\(|\b(?:RegExp|BigInt|decodeURI|encodeURI)/;

/**
 * When only strings, numbers and booleans cross and nothing throws, typed parameters carry them:
 * a module that exports one string function grows by a few hundred bytes instead of the object runtime.
 */
function scalarPrelude(targets: readonly BridgedExport[], prelude: PreludeTarget): string {
  let text = textHelpers(prelude.helper, "string");
  for (const target of targets) {
    const { params, result } = target.scalars!;
    const letters = params.map((param, index) => (index < target.required ? param[0]! : param[0]!.toUpperCase()));
    const signature: Record<string, ParamType> = { [`${B}argc`]: "number" };
    params.forEach((param, index) => (signature[argument(index)] = param));
    const body = forward(
      target,
      params.map((_, index) => argument(index)),
    );
    text += prelude.helper(`scalar_${letters.join("")}${result[0]}_${target.exportName}`, signature, result, body);
  }
  return text;
}

/**
 * The text to append to the entry file, or `undefined` when every export
 * already works from JavaScript. `sources` decides which built-ins need a
 * reader: a value of a kind no source names cannot come out of the module.
 */
export function valueBridgePrelude(
  options: CompileOptions,
  program: Pick<MultiTypedAST, "entryFile" | "checker" | "sourceFiles"> & { readonly claims?: DtsEntrypointSeeds },
): string | undefined {
  if (!valueBridgeRequested(options)) return undefined;
  const { entryFile: entry, checker, sourceFiles: sources, claims } = program;
  if (entry.text.includes(B)) return undefined;
  const js = /\.[cm]?jsx?$/.test(entry.fileName);
  const targets = bridgedExports(entry, checker, js, claims);
  if (targets.length === 0) return undefined;
  const prelude = preludeTarget(js, (pattern) => sources.some((source) => pattern.test(source.text)));
  const imports = targets.map(({ from, localName }) =>
    from ? `import { ${from.name} as ${localName} } from ${JSON.stringify(from.specifier)};\n` : "",
  );
  const scalar = !prelude.names(MAY_THROW) && targets.every((target) => target.scalars !== undefined);
  return `\n${imports.join("")}${scalar ? scalarPrelude(targets, prelude) : valuePrelude(targets, prelude)}`;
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
