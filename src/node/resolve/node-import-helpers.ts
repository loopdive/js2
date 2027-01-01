// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { requestGuard } from "../commonjs/cjs-computed-require.js";
import { errorCodeSource } from "./package-errors.js";

// Keep constructors outside the importing scope. Each call creates its
// own rejection, after evaluating the options and reading its attributes.
export function importFailureSource(data = false) {
  const construct = data
    ? `if (code === "SyntaxError") throw new SyntaxError(message);
  const error = code === "ERR_UNKNOWN_MODULE_FORMAT" ? new RangeError(message) :
    code === "ERR_INVALID_URL" || url === null ? new TypeError(message) : new Error(message);
  if (code === "ERR_INVALID_URL") error.input = url;
  else if (url) error.url = url;`
    : `const error = url === null ? new TypeError(message) : new Error(message);`;
  return `function object(value) {
  return typeof value === "function" || (value !== null && typeof value === "object");
}
function attributesOf(options) {
  if (options !== undefined) {
    if (!object(options)) throw new TypeError("The second argument to import() must be an object");
    const attrs = options.with;
    if (attrs !== undefined) {
      if (!object(attrs)) throw new TypeError("The 'with' option must be an object");
      const entries = Object.entries(attrs);
      for (const [, value] of entries)
        if (typeof value !== "string") throw new TypeError("Import attribute value must be a string");
      return entries;
    }
  }
}
export async function rejectImport(message, code, url, options) {
  attributesOf(options);
  await undefined;
  ${construct}
  ${errorCodeSource}
  ${data ? "" : "if (url) error.url = url;"}
  throw error;
}`;
}

const traceSource = `
import { tracingChannel } from "node:diagnostics_channel";
const channel = tracingChannel("module.import");
export function traceImport(url, parentURL, load) {
  return channel.tracePromise(load, { __proto__: null, parentURL, url });
}
`;

// Getters and non-string values reject before Node starts the channel.
// Node keys ES jobs by URL and type. Other string attributes only
// matter when creating the job. A rejected validation does not cache it.
function builtinSource(trace: boolean) {
  return `
const loaded = new Set();
const builtinURL = id => id.startsWith("node:") ? id : "node:" + id;
export function markBuiltin(id) { loaded.add(builtinURL(id)); }
export function importBuiltin(id, options, load, parentURL) {
  let entries;
  try { entries = attributesOf(options); }
  catch (error) { return Promise.reject(error); }
  function checked() {
    const url = builtinURL(id);
    if (!entries || !entries.length || (loaded.has(url) && !entries.some(([key]) => key === "type"))) {
      loaded.add(url);
      return load();
    }
    const [key, value] = entries.find(([key]) => key !== "type") || entries[0];
    if (key === "type" && value === "json")
      return rejectImport('Module "' + url + '" is not of type "json"', "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE", null);
    return rejectImport('Import attribute "' + key + '" with value "' + value + '" is not supported in ' + url,
      "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED", null);
  }
  return ${trace ? "traceImport(id, parentURL, checked)" : "checked()"};
}
`;
}

export function importHelpers(needed: ReadonlySet<string>) {
  const trace = needed.has("traceImport");
  const options = needed.has("importBuiltin") || needed.has("markBuiltin");
  return [
    needed.has("unlinked") ? requestGuard("import") : "",
    options || needed.has("rejectImport") ? importFailureSource() : "",
    trace ? traceSource : "",
    options ? builtinSource(trace) : "",
  ].join("\n");
}
