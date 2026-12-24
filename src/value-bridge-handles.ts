// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8980) The value bridge for the IR path, whose exports carry numbers only.
 *
 * Every value that crosses gets a number, its place in a table that the module keeps until the call is over. The helpers
 * and wrappers are the ones of `value-bridge-prelude.ts`; `src/runtime/value-bridge.ts` drives both forms, because it
 * never looks inside a value of the module.
 *
 * Two sources join the program: a JavaScript module with the table and the helpers, and a typed entry, since only an
 * export that declares its numbers is callable from JavaScript.
 */
import { PLAIN_NUMBERS_PREFIX, RUN_REALM_JOBS, VALUE_BRIDGE_PREFIX as B } from "./shared/contracts/value-bridge-abi.js";
import type { BridgedExport } from "./value-bridge-exports.js";
import {
  type HelperWriter,
  type ParamType,
  preludeTarget,
  type PreludeTarget,
  usedTypedArrays,
} from "./value-bridge-helpers.js";
import { valuePrelude } from "./value-bridge-prelude.js";

export interface HandleBridge {
  /** The JavaScript module with the values. */
  readonly bridge: string;
  /** The typed entry that exports the numbers. */
  readonly entry: string;
}

const TABLE = `
function ${RUN_REALM_JOBS}() {}
let ${B}values = [];
let ${B}numbers = new Map();
function ${B}keep(value) {
  const shared = (typeof value === "object" && value !== null) || typeof value === "function";
  if (shared) {
    const known = ${B}numbers.get(value);
    if (known !== undefined) return known;
    ${B}numbers.set(value, ${B}values.length);
  }
  ${B}values.push(value);
  return ${B}values.length - 1;
}
`;

const isValue = (type: string): boolean => type !== "number" && type !== "boolean" && type !== "void";

/** The two sources for `targets`, which `program` (a module specifier) exports. */
export function handleBridge(
  targets: readonly BridgedExport[],
  specifiers: { readonly program: string; readonly bridge: string },
  names: PreludeTarget["names"],
): HandleBridge {
  const plain = targets.filter(takesOnlyNumbers);
  const bridged = targets
    .filter((target) => !takesOnlyNumbers(target))
    .map((target) => ({ ...target, slots: target.slots.map(() => undefined) }));
  const exported: string[] = [];
  const entry: string[] = [];
  // A program that runs nothing at its start never sets up the built-ins its functions call.
  let bridge = `import ${JSON.stringify(specifiers.program)};\nlet ${B}started = 1;\n`;

  const publish = (inner: string, name: string, params: readonly string[], isVoid: boolean): void => {
    exported.push(inner);
    const call = `${inner}(${params.join(", ")})`;
    entry.push(
      `export ${name === "default" ? "default function" : `function ${name}`}(` +
        `${params.map((param) => `${param}: number`).join(", ")}): ${isVoid ? "void" : "number"} ` +
        `{ ${isVoid ? call : `return Number(${call})`}; }\n`,
    );
  };
  const helper: HelperWriter = (name, params, result, body) => {
    const list = Object.entries(params) as [string, ParamType][];
    const text = list.map(([param]) => param).join(", ");
    const args = list.map(([param, type]) => (isValue(type) ? `${B}values[${param}]` : param)).join(", ");
    const call = `${B}${name}(${args})`;
    const publicName = `${B}${name}`;
    const inner = `${B}n_${name}`;
    bridge += `function ${B}${name}(${text}) { ${body} }\n`;
    bridge += `export function ${inner}(${text}) { ${result === "void" ? call : `return ${isValue(result) ? `${B}keep(${call})` : call}`}; }\n`;
    publish(
      inner,
      publicName.startsWith(PLAIN_NUMBERS_PREFIX) ? publicName.slice(PLAIN_NUMBERS_PREFIX.length) : publicName,
      list.map(([param]) => param),
      result === "void",
    );
    return "";
  };

  for (const target of targets) {
    bridge += `import { ${target.exportName} as ${target.localName} } from ${JSON.stringify(specifiers.program)};\n`;
  }
  if (bridged.length > 0) {
    // What `valuePrelude` returns are the lines between the helpers: the bridge's own variables.
    const variables = valuePrelude(bridged, { ...preludeTarget(true, names), helper });
    bridge += TABLE + variables;
    // The jobs a call queued. Only a function that handles values can run them, hence the text.
    helper("run_jobs", {}, "void", `${RUN_REALM_JOBS}(); ${B}text = String(${B}values.length);`);
    // The IR path tells typed arrays apart, so the caller need not know the declared type.
    const views = usedTypedArrays(names).map((name) => `if (v instanceof ${name}) return "${name}"; `);
    if (views.length > 0) helper("view_name", { v: "any" }, "string", `${views.join("")}return "Array";`);
    helper("release", {}, "void", `${B}values = []; ${B}numbers = new Map();`);
  }
  for (const target of plain) {
    const inner = `${B}n_${target.localName}`;
    const params = target.slots.map((_, index) => `a${index}`);
    bridge += `export function ${inner}(${params.join(", ")}) { return ${target.localName}(${params.join(", ")}); }\n`;
    publish(inner, target.exportName, params, target.scalars!.result === "void");
  }
  return {
    bridge,
    entry: `import { ${exported.join(", ")} } from ${JSON.stringify(specifiers.bridge)};\n${entry.join("")}`,
  };
}

/** JavaScript can call the export as it is. */
export function takesOnlyNumbers({ scalars, slots, required }: BridgedExport): boolean {
  return (
    scalars !== undefined &&
    required === slots.length &&
    scalars.result !== "string" &&
    !scalars.params.includes("string")
  );
}
