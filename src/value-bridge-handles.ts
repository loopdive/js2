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
import {
  ABSENT_PREFIX,
  PLAIN_NUMBERS_PREFIX,
  RESUME,
  RESUME_REALM,
  RUN_JOBS,
  RUN_REALM_JOBS,
  TEXT_CALLS,
  TEXT_CALL_TYPES,
  VALUE_BRIDGE_PREFIX as B,
  VALUES_BEGIN,
  VALUES_END,
} from "./shared/contracts/value-bridge-abi.js";
import { exportSignatureForSlots, type ExportSignature } from "./ir/types.js";
import { ADDRESS_CALL, MAILBOX_CALLS, JS_SCALAR, JS_ARGUMENT } from "./shared/contracts/text-copy-abi.js";
import { RUNS_LATER } from "./compiler/global-libraries.js";
import { type BridgedExport, takesOnlyNumbers } from "./value-bridge-exports.js";
import { type HelperWriter, type ParamType, preludeTarget, type PreludeTarget } from "./value-bridge-helpers.js";
import { valuePrelude } from "./value-bridge-prelude.js";

export interface HandleBridge {
  /** The JavaScript module with the values. */
  readonly bridge: string;
  /** The typed entry that exports the numbers. */
  readonly entry: string;
  /** What the numeric entry cannot express about the calls JavaScript makes directly. */
  readonly scalarSignatures: Record<string, ExportSignature> | undefined;
}

/** A value has one number however often it crosses, so that JavaScript can tell objects apart. */
const TABLE = `
let ${B}values = [];
let ${B}kept = 0;
let ${B}numbers = new Map();
function ${B}keep_primitive(value) {
  ${B}values[${B}kept] = value;
  return ${B}kept++;
}
function ${B}keep_object(value) {
  ${B}numbers.set(value, ${B}kept);
  return ${B}keep_primitive(value);
}
function ${B}keep(value) {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return ${B}keep_primitive(value);
  const known = ${B}numbers.get(value);
  return known !== undefined ? known : ${B}keep_object(value);
}
`;

/** The string that is on its way, whole. */
const openText = (helper: HelperWriter): string =>
  [`let ${B}text = "";\n`, TEXT_CALL_TYPES, helper("text_end", {}, "any", `return ${B}text;`, "primitive")].join("");

/** Opens the text of a value and answers its length. */
const openValue = (helper: HelperWriter): string =>
  helper("text_open", { v: "any" }, "number", `${B}text = String(v); return ${B}text.length;`);

/** (#9300) Carries a string in or out as three code units per call (`TEXT_PACK`), and the rest one by one. */
function packedTextHelpers(helper: HelperWriter): string {
  const { create, put, unitAt } = TEXT_CALLS;
  return [
    openText(helper),
    helper("text_start", { n: "number" }, "void", `${B}text = ${create}(+n);`),
    helper("text_put", { i: "number", c: "number" }, "void", `${put}(${B}text, +i, +c);`),
    helper(
      "text_put_pack",
      { i: "number", p: "number" },
      "void",
      `const t = ${B}text; ${put}(t, +i, +p); ${put}(t, +i + 1, p / 65536); ${put}(t, +i + 2, p / 4294967296);`,
    ),
    openValue(helper),
    helper("text_unit", { i: "number" }, "number", `return ${unitAt}(${B}text, +i);`),
    helper(
      "text_pack",
      { i: "number" },
      "number",
      `const t = ${B}text; ` +
        `return ${unitAt}(t, +i) + ${unitAt}(t, +i + 1) * 65536 + ${unitAt}(t, +i + 2) * 4294967296;`,
    ),
  ].join("");
}

/** (#9314) Copies a whole string per call, with the engine's help (`text-copy-abi.ts`). */
function mailboxHelpers(helper: HelperWriter): string {
  const { receive, send } = MAILBOX_CALLS;
  return [
    openText(helper),
    `function ${receive}(t) {}\nfunction ${send}(t) {}\n`,
    helper("text_receive", { n: "number" }, "void", `${B}text = ${TEXT_CALLS.create}(+n); ${receive}(${B}text);`),
    helper("text_send", { v: "any" }, "void", `${B}text = String(v); ${send}(${B}text);`),
  ].join("");
}

/** (#9314) Tells where the units of a string lie in linear memory (`text-copy-abi.ts`). */
function memoryHelpers(helper: HelperWriter): string {
  return [
    openText(helper),
    `function ${ADDRESS_CALL}(t) { return 0; }\n`,
    helper(
      "text_create",
      { n: "number" },
      "number",
      `${B}text = ${TEXT_CALLS.create}(+n); return ${ADDRESS_CALL}(${B}text);`,
    ),
    openValue(helper),
    helper("text_address", {}, "number", `return ${ADDRESS_CALL}(${B}text);`),
  ].join("");
}

/** Lets go of the values from the number `from` on. */
const FORGET =
  `for (let i = from; i < ${B}kept; i++) ${B}numbers.delete(${B}values[i]); ` +
  `if (from < ${B}kept) ${B}values.length = ${B}kept = from;`;

/**
 * (#9352) With linear memory the values of a call go together, so nothing older may refer to them: the table is one of them,
 * unless a promise of an earlier call still has a value there.
 */
function addMemoryScope(sources: BridgeSources): void {
  sources.number(VALUES_BEGIN, [], "void", `if (${B}kept === 0) { ${B}values = []; ${B}numbers = new Map(); }`);
  sources.number(
    VALUES_END,
    ["from"],
    "void",
    `if (from > 0) { ${FORGET} } else { ${B}values = ${B}numbers = undefined; ${B}kept = 0; } ` +
      `${B}text = ""; ${B}box = undefined;`,
  );
}

/** What carries the strings of a module. */
const TEXT_HELPERS = {
  packs: packedTextHelpers,
  mailbox: mailboxHelpers,
  linearMailbox: mailboxHelpers,
  memory: memoryHelpers,
} as const;
export type TextWay = keyof typeof TEXT_HELPERS;

/**
 * The IR path sets up the built-ins and the function values of a module where its statements run, and calls a value only
 * in a program that makes a function. A module of declarations only gets both from this statement.
 */
export const STARTUP_STATEMENT = `const ${B}started = () => 1;\n`;

const isValue = (type: ParamType | string): boolean => type !== "number" && type !== "boolean" && type !== "void";

/** Collects the two sources: a function of the bridge and the typed export that calls it. */
class BridgeSources {
  private bridge = "";
  private readonly imported: string[] = [];
  private entry = "";

  add(text: string): void {
    this.bridge += text;
  }

  /** `body` over number parameters, exported as `publicName`. The entry's own name for it can hide no built-in. */
  number(publicName: string, params: readonly string[], result: "void" | "number", body: string): void {
    const inner = `${B}f${this.imported.length}`;
    const list = params.join(", ");
    this.bridge += `export function ${inner}(${list}) { ${body} }\n`;
    this.imported.push(inner);
    const typed = params.map((param) => `${param}: number`).join(", ");
    const call = result === "void" ? `${inner}(${list});` : `return Number(${inner}(${list}));`;
    this.entry += `function ${B}x_${inner}(${typed}): ${result} { ${call} }\nexport { ${B}x_${inner} as ${publicName} };\n`;
  }

  /** A helper of the bridge under its own name, and its form that takes and returns the numbers of values. */
  readonly helper: HelperWriter = (name, params, result, body, made) => {
    const list = Object.keys(params);
    const args = list.map((param) => (isValue(params[param]!) ? `${B}values[${param}]` : param));
    const call = `${B}${name}(${args.join(", ")})`;
    this.bridge += `function ${B}${name}(${list.join(", ")}) { ${body} }\n`;
    const publicName = `${B}${name}`;
    this.number(
      publicName.startsWith(PLAIN_NUMBERS_PREFIX) ? publicName.slice(PLAIN_NUMBERS_PREFIX.length) : publicName,
      list,
      result === "void" ? "void" : "number",
      result === "void"
        ? `${call};`
        : `return ${isValue(result) ? `${B}keep${made ? `_${made}` : ""}(${call})` : call};`,
    );
    return "";
  };

  finish(bridgeSpecifier: string, scalarSignatures: HandleBridge["scalarSignatures"]): HandleBridge {
    // TypeScript drops an import of no names, and the program would then not run before this file.
    const names = this.imported.length > 0 ? `{ ${this.imported.join(", ")} } from ` : "";
    const imports = `import ${names}${JSON.stringify(bridgeSpecifier)};\n`;
    return { bridge: this.bridge, entry: imports + this.entry, scalarSignatures };
  }
}

/**
 * The two sources for `targets`, which `program` (a module specifier) exports. The start of a `command` may end with a
 * call of its `main`.
 */
export function handleBridge(
  targets: readonly BridgedExport[],
  specifiers: { readonly program: string; readonly bridge: string },
  names: PreludeTarget["names"],
  texts: TextWay = "packs",
  callsMain = false,
  component?: { handles: ReadonlySet<string>; extend: (helper: HelperWriter, forget: string) => string },
): HandleBridge {
  const sources = new BridgeSources();
  const program = JSON.stringify(specifiers.program);
  sources.add(`import ${program};\n`);
  for (const { exportName, localName } of targets) {
    sources.add(`import { ${exportName} as ${localName} } from ${program};\n`);
  }
  sources.add(STARTUP_STATEMENT);
  if (callsMain) sources.add(`import { main as ${B}main } from ${program};\n${B}main();\n`);
  sources.add(`function ${RUN_REALM_JOBS}() {}\n`);
  // (#9181) Such a call ends like a task of JavaScript, with the promise jobs it queued; (#9157, #9257) it also waits
  // for the timers it started, or has its host wait.
  const asTask = (call: string): string =>
    names(QUEUES_JOBS) || names(RUNS_LATER) ? `try { ${call} } finally { ${RUN_REALM_JOBS}(); }` : call;
  for (const target of targets.filter(takesOnlyNumbers)) addNumberFunction(sources, target, asTask);
  // A caller without the bridge still gets a number of a result that may be something else.
  const bridged = targets.filter(
    (target) => target.mayAnswerOther || !takesOnlyNumbers(target) || component?.handles.has(target.exportName),
  );
  if (bridged.length > 0) addValueFunctions(sources, bridged, names, texts);
  if (component) sources.add(component.extend(sources.helper, FORGET));
  return sources.finish(specifiers.bridge, scalarExportSignatures(targets, bridged));
}

function addValueFunctions(
  sources: BridgeSources,
  targets: readonly BridgedExport[],
  names: PreludeTarget["names"],
  texts: TextWay,
): void {
  const { helper } = sources;
  sources.add(TABLE);
  const text = TEXT_HELPERS[texts];
  // Untyped code takes any value as it is. What `valuePrelude` returns are the lines between the helpers.
  const untyped = targets.map((target) => ({ ...target, slots: target.slots.map(() => undefined) }));
  sources.add(valuePrelude(untyped, { ...preludeTarget(true, names), helper, text }));
  // Every handle (even for undefined) is nonnegative. Report a hole with -1 in the same call as a read.
  sources.number(
    `${B}array_at`,
    ["h", "i"],
    "number",
    `const a = ${B}values[h]; return Object.hasOwn(a, i) ? ${B}keep(a[i]) : -1;`,
  );
  sources.number(`${B}array_gap`, ["h", "n"], "void", `${B}values[h].length = n;`);
  if (texts === "mailbox" || texts === "linearMailbox") addStringEntries(sources, targets);
  if (texts === "memory" || texts === "linearMailbox") addMemoryScope(sources);
  else sources.number(VALUES_END, ["from"], "void", FORGET);
}

/** Each fixed scalar signature gets an ordinary Wasm export as well as the
 * dynamic entry. Move the inputs into locals before any user code can reenter. */
function addStringEntries(sources: BridgeSources, targets: readonly BridgedExport[]): void {
  let inputs = 0;
  for (const { scalars, exportName, localName, required, mayAnswerOther, mayBeAbsent } of targets) {
    if (!scalars || mayAnswerOther || mayBeAbsent || required !== scalars.params.length) continue;
    const { params, result } = scalars;
    if (result !== "string" && !params.includes("string")) continue;
    const types = [...params, result].map((type) => type[0]).join("");
    const numbers: string[] = [];
    let open = "",
      index = 0;
    const args = params.map((type, i) => {
      const name = "a" + i;
      if (type !== "string") {
        numbers.push(name);
        return type === "boolean" ? name + " !== 0" : name;
      }
      const slot = JS_ARGUMENT + index++;
      if (index > inputs) {
        inputs = index;
        sources.add(`let ${slot} = "";\n`);
        sources.number(slot, ["n"], "void", `${slot} = ${TEXT_CALLS.create}(+n); ${MAILBOX_CALLS.receive}(${slot});`);
      }
      open += `const ${name} = ${slot}; ${slot} = ""; `;
      return name;
    });
    const call = `${localName}(${args.join(", ")})`;
    const body =
      result === "string" ? `${MAILBOX_CALLS.send}(${call});` : result === "void" ? call + ";" : "return " + call + ";";
    sources.number(
      JS_SCALAR + types + "_" + exportName,
      numbers,
      result === "string" || result === "void" ? "void" : "number",
      open + body,
    );
  }
}

/** The exports by which a program runs the promise jobs a call left, and (#9257) the timers that are due. */
export const JOBS_EXPORTS = `
function ${RUN_REALM_JOBS}() {}
function ${RESUME_REALM}() {}
export function ${RUN_JOBS}() { ${RUN_REALM_JOBS}(); }
export function ${RESUME}() { ${RESUME_REALM}(); }
`;

/** What queues a promise job. */
export const QUEUES_JOBS = /\b(?:async|Promise|queueMicrotask|fromAsync)\b|\bimport\s*\(/;

/** (#10349) The numeric entry hides Boolean slots. The value bridge already handles all its own calls. */
function scalarExportSignatures(
  targets: readonly BridgedExport[],
  bridged: readonly BridgedExport[],
): HandleBridge["scalarSignatures"] {
  if (bridged.length === targets.length) return undefined;
  const handles = new Set(bridged);
  let signatures: Record<string, ExportSignature> | undefined;
  for (const target of targets) {
    if (!target.scalars || handles.has(target)) continue;
    const signature = exportSignatureForSlots(target.scalars.params, [target.scalars.result]);
    if (!signature) continue;
    signatures ??= Object.create(null) as Record<string, ExportSignature>;
    signatures[target.exportName] = signature;
  }
  return signatures;
}

function addNumberFunction(
  sources: BridgeSources,
  { exportName, localName, scalars, mayAnswerOther, mayBeAbsent }: BridgedExport,
  asTask: (call: string) => string,
): void {
  const { params, result } = scalars!;
  const names = params.map((_, index) => `a${index}`);
  const args = params.map((type, index) => (type === "boolean" ? `a${index} !== 0` : `a${index}`));
  const call = `${localName}(${args.join(", ")});`;
  if (mayBeAbsent && !mayAnswerOther) {
    const absent = `${ABSENT_PREFIX}${exportName}`;
    sources.add(`let ${absent} = 0;\n`);
    const body = `const r = ${call} ${absent} = typeof r === "undefined" ? 1 : 0; return r;`;
    sources.number(exportName, names, "number", asTask(body));
    sources.number(absent, [], "number", `return ${absent};`);
  } else if (result === "void") sources.number(exportName, names, "void", asTask(call));
  else sources.number(exportName, names, "number", asTask(`return ${call}`));
}
