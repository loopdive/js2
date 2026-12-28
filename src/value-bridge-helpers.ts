// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8932) The exports that carry a value between JavaScript and a standalone module, one number per call: what kind a
 * value is, its parts, and builders for new ones. `src/runtime/value-bridge.ts` calls them.
 */
import { TYPED_ARRAY_NAMES, VALUE_BRIDGE_PREFIX as B, VALUE_KIND as K } from "./shared/contracts/value-bridge-abi.js";

export type ParamType = "any" | "number" | "string" | "boolean" | "void" | "Map<any, any>" | "Set<any>";

/** What a helper that returns a value makes: a primitive or an object that nobody has seen; absent, any value. */
export type Made = "primitive" | "object";

/** Writes one exported helper of the bridge. */
export type HelperWriter = (
  name: string,
  params: Readonly<Record<string, ParamType>>,
  result: string,
  body: string,
  made?: Made,
) => string;

/** What the bridge is written for: the entry's language, and which names the program's source mentions. */
export interface PreludeTarget {
  readonly helper: HelperWriter;
  /** A local's type annotation, which JavaScript does without. */
  readonly annotation: (type: string) => string;
  readonly names: (pattern: RegExp) => boolean;
  /** Carries the text of `any` values in and out. */
  readonly text: (helper: HelperWriter) => string;
}

export function preludeTarget(js: boolean, names: PreludeTarget["names"]): PreludeTarget {
  return {
    helper: helperWriter(js),
    annotation: (type) => (js ? "" : `: ${type}`),
    names,
    text: (helper) => textHelpers(helper, "any"),
  };
}

/** A JavaScript entry carries the parameter types as JSDoc. */
function helperWriter(js: boolean): HelperWriter {
  return (name, params, result, body) => {
    const entries = Object.entries(params);
    const list = entries.map(([param, type]) => (js ? param : `${param}: ${type}`)).join(", ");
    const doc = js
      ? `/**\n${entries.map(([param, type]) => ` * @param {${type}} ${param}\n`).join("")} * @returns {${result}}\n */\n`
      : "";
    return `${doc}export function ${B}${name}(${list})${js ? "" : `: ${result}`} { ${body} }\n`;
  };
}

/** Carries a string in or out as one code unit per call. */
export function textHelpers(helper: HelperWriter, value: "any" | "string"): string {
  return [
    `let ${B}text = "";\n`,
    helper("text_start", {}, "void", `${B}text = "";`),
    helper("text_push", { c: "number" }, "void", `${B}text += String.fromCharCode(c);`),
    helper("text_end", {}, value, `return ${B}text;`),
    helper(
      "text_open",
      { v: value },
      "number",
      `${B}text = ${value === "string" ? "v" : "String(v)"}; return ${B}text.length;`,
    ),
    helper("text_unit", { i: "number" }, "number", `return ${B}text.charCodeAt(i);`),
  ].join("");
}

/** The built-ins that the program can hand out: a value of a kind no source names cannot come out of the module. */
const MAKES_REGEXP = /\bRegExp\b/;
/** A slash where an expression starts: a literal, but for a division after a line end, which costs only a reader. */
const REGEXP_LITERAL = /(?:[=(,:;!&|?{}[>]|\breturn)\s*\/(?![/*])/;

function usedBuiltins(names: PreludeTarget["names"]) {
  // The module tells a Map from a Set by its tag, not by `instanceof`.
  const tagged = (name: string): string => `Object.prototype.toString.call(v) === "[object ${name}]"`;
  return [
    { kind: K.map, test: tagged("Map"), used: names(/\bMap\b/) },
    { kind: K.set, test: tagged("Set"), used: names(/\bSet\b/) },
    { kind: K.date, test: "v instanceof Date", used: names(/\bDate\b/) },
    { kind: K.regexp, test: tagged("RegExp"), used: names(MAKES_REGEXP) || names(REGEXP_LITERAL) },
    { kind: K.promise, test: "v instanceof Promise", used: names(/\b(?:Promise|async)\b/) },
  ].filter((builtin) => builtin.used);
}

function usedTypedArrays(names: PreludeTarget["names"]) {
  return TYPED_ARRAY_NAMES.filter((name) =>
    names(name === "Uint8Array" ? /\b(?:Uint8Array|TextEncoder)\b/ : new RegExp(`\\b${name}\\b`)),
  );
}

/** Readers and builders for any value. */
export function valueHelpers(target: PreludeTarget): string {
  const builtins = usedBuiltins(target.names);
  const typedArrays = usedTypedArrays(target.names);
  const kinds = new Set<number>(builtins.map(({ kind }) => kind));
  return [
    target.text(target.helper),
    kindHelper(target, [
      { kind: K.error, test: "v instanceof Error" },
      ...builtins,
      ...(typedArrays.length > 0 ? [{ kind: K.bytes, test: "ArrayBuffer.isView(v)" }] : []),
    ]),
    primitiveHelpers(target),
    recordHelpers(target),
    builtinHelpers(target, kinds),
    typedArrayHelpers(target, typedArrays),
  ].join("");
}

function kindHelper({ helper }: PreludeTarget, instanceKinds: readonly { kind: number; test: string }[]): string {
  const plain = `const ${B}plain = Object.prototype;\n`;
  return (
    plain +
    helper(
      "kind",
      { v: "any" },
      "number",
      `if (v === undefined) return ${K.undefined}; if (v === null) return ${K.null}; const t = typeof v; ` +
        `if (t === "number") return ${K.number}; if (t === "string") return ${K.string}; ` +
        `if (t === "boolean") return ${K.boolean}; if (t === "bigint") return ${K.bigint}; ` +
        `if (t === "function") return ${K.function}; if (t === "symbol") return ${K.symbol}; ` +
        // Most are plain objects: they should not pay for the search that each of the other questions is.
        `if (Object.getPrototypeOf(v) === ${B}plain) return ${K.object}; ` +
        `if (Array.isArray(v)) return ${K.array}; ` +
        instanceKinds.map(({ kind, test }) => `if (${test}) return ${kind}; `).join("") +
        `return ${K.object};`,
    )
  );
}

function primitiveHelpers({ helper, annotation, names }: PreludeTarget): string {
  let text = `/** @type {any} */\nlet ${B}box${annotation("any")} = undefined;\n`;
  text += helper("number", { v: "any" }, "number", "return v === true ? 1 : v === false ? 0 : +v;");
  text += helper(
    "string",
    { v: "any" },
    "string",
    `if (typeof v !== "string") throw new TypeError("Expected a string"); return v;`,
  );
  text += helper("from_undefined", {}, "any", "return undefined;", "primitive");
  text += helper("from_null", {}, "any", "return null;", "primitive");
  // Through a variable: a JavaScript function that returns a number returns it raw, whatever its JSDoc says.
  text += helper("from_number", { n: "number" }, "any", `${B}box = n; return ${B}box;`, "primitive");
  text += helper("from_boolean", { n: "number" }, "any", `${B}box = n !== 0; return ${B}box;`, "primitive");
  if (names(/\bBigInt\b|\bbigint\b|\b\d+n\b/)) {
    text += helper("bigint", {}, "any", `return BigInt(${B}text);`, "primitive");
  }
  return text;
}

/** Arrays and plain objects. */
function recordHelpers({ helper, annotation }: PreludeTarget): string {
  let text = "";
  text += helper("count", { v: "any" }, "number", "return v.length;");
  // A tuple's elements are only readable through its iterator.
  text += helper("list", { v: "any" }, "any", "return Array.from(v);");
  text += helper("at", { v: "any", i: "number" }, "any", "return v[i];");
  text += helper("keys", { v: "any" }, "any", "return Object.keys(v);");
  text += helper("get", { v: "any", k: "any" }, "any", "return v[k];");
  text += helper("array", {}, "any", `const a${annotation("any[]")} = []; return a;`, "object");
  text += helper("push", { a: "any", v: "any" }, "void", "a.push(v);");
  text += helper("object", {}, "any", `const o${annotation("any")} = {}; return o;`, "object");
  // The compiler lowers this call as DEFINE_RECORD_FIELD. An own property must bypass inherited setters.
  text += helper("set", { o: "any", k: "any", v: "any" }, "void", "o[k] = v;");
  return text;
}

function builtinHelpers({ helper, annotation, names }: PreludeTarget, kinds: ReadonlySet<number>): string {
  let text = "";
  if (kinds.has(K.map)) {
    text += helper("map", {}, "any", "return new Map();", "object");
    text += helper("map_set", { m: "Map<any, any>", k: "any", v: "any" }, "void", "m.set(k, v);");
    text += helper(
      "map_entries",
      { m: "Map<any, any>" },
      "any",
      `const r${annotation("any[]")} = []; m.forEach((v, k) => { r.push(k); r.push(v); }); return r;`,
    );
  }
  if (kinds.has(K.set)) {
    text += helper("new_set", {}, "any", "return new Set();", "object");
    text += helper("set_add", { s: "Set<any>", v: "any" }, "void", "s.add(v);");
    text += helper(
      "set_values",
      { s: "Set<any>" },
      "any",
      `const r${annotation("any[]")} = []; s.forEach((v) => { r.push(v); }); return r;`,
    );
  }
  if (kinds.has(K.date)) {
    text += helper("date", { t: "number" }, "any", "return new Date(t);", "object");
    text += helper("date_time", { d: "any" }, "number", "return d.getTime();");
  }
  // A program that only writes literals does without the compiler for patterns that a new RegExp needs.
  if (kinds.has(K.regexp) && names(MAKES_REGEXP)) {
    text += helper("regexp", { p: "any", f: "any" }, "any", "return new RegExp(p, f);");
    text += helper("regexp_index", { r: "any", i: "any" }, "void", "r.lastIndex = i;");
  }
  if (kinds.has(K.promise)) {
    text += helper(
      "watch",
      { p: "any" },
      "any",
      `const s${annotation("any")} = { state: 0, result: undefined }; ` +
        `p.then((v${annotation("any")}) => { s.result = v; s.state = 1; }, (e${annotation("any")}) => { s.result = e; s.state = 2; }); return s;`,
    );
    text += helper("watch_done", { s: "any" }, "number", "return s.state;");
    text += helper("watch_value", { s: "any" }, "any", "return s.result;");
  }
  return text;
}

function typedArrayHelpers({ helper }: PreludeTarget, typedArrays: readonly string[]): string {
  if (typedArrays.length === 0) return "";
  const views = typedArrays.map((name) => `if (v instanceof ${name}) return "${name}"; `);
  const parts = [
    helper("view_name", { v: "any" }, "string", `${views.join("")}return "Array";`),
    helper("new_bytes", { n: "number" }, "any", "return n % 4 ? new Uint8Array(n) : new Uint32Array(n / 4);", "object"),
    helper("put_bits", { a: "any", i: "number", v: "number" }, "void", "a[i] = v;"),
    helper("view_buffer", { v: "any" }, "any", "return v.buffer;"),
    helper(
      "view_bytes",
      { b: "any" },
      "any",
      "return b.byteLength % 4 ? new Uint8Array(b) : new Uint32Array(b);",
      "object",
    ),
    helper("read_bits", { a: "any", i: "number" }, "number", "return a[i];"),
  ];
  for (const name of typedArrays) {
    parts.push(
      helper(
        `view_${name}`,
        { b: "any", o: "number", n: "number" },
        "any",
        `return new ${name}(b.buffer, o, n);`,
        "object",
      ),
    );
  }
  return parts.join("");
}
