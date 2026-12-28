// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Evaluating a literal keeps all its elements alive until the array is built.
// Cap the number of pending rows per function, including in nested tables.
const ROWS = 256;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const copy = `function __cjs_copy(out, start, values) {
  for (let i = 0; i < values.length; i++) out[start + i] = values[i];
}
`;

/** Describe the value without serializing -0 as 0 or overflowing JSON numbers as null. */
function expression(value: Json, helpers: string[]): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return value < 0 ? "-1e999" : "1e999";
    return Object.is(value, -0) ? "-0" : String(value);
  }
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (!Array.isArray(value)) {
    const properties = Object.entries(value).map(([name, item]) => {
      const key = name === "__proto__" ? '["__proto__"]' : JSON.stringify(name);
      return key + ":" + expression(item, helpers);
    });
    return "{" + properties.join(",") + "}";
  }
  if (value.length <= ROWS) return "[" + value.map((item) => expression(item, helpers)).join(",") + "]";
  return splitArray(value, helpers);
}

function splitArray(array: Json[], helpers: string[]): string {
  const calls = [];
  for (let start = 0; start < array.length; start += ROWS) {
    const literal = expression(array.slice(start, start + ROWS), helpers);
    const part = "__cjs_rows_" + helpers.length;
    helpers.push(`function ${part}() { return ${literal}; }\n`);
    calls.push(`  __cjs_copy(out, ${start}, ${part}());`);
  }
  const name = "__cjs_array_" + helpers.length;
  // Create own writable data properties before assigning. Neither inherited
  // setters nor a modified Array prototype can intercept construction.
  const dense = "null,".repeat(array.length);
  helpers.push(`function ${name}() {
  const out = [${dense}];
${calls.join("\n")}
  return out;
}
`);
  return name + "()";
}

/** Unchanged literal for small files. Invalid JSON still throws only at load time. */
export function jsonInitializer(text: string): { helpers: string; value: string } {
  let large = false;
  let hasProto = false;
  let data: Json;
  try {
    data = JSON.parse(text, (key, value) => {
      large ||= Array.isArray(value) && value.length > ROWS;
      hasProto ||= key === "__proto__";
      return value;
    });
  } catch {
    return { helpers: "", value: `JSON.parse(${JSON.stringify(text)})` };
  }
  if (!large && !hasProto) return { helpers: "", value: text };
  const helpers: string[] = [];
  const value = expression(data, helpers);
  return { helpers: (large ? copy : "") + helpers.join(""), value };
}
