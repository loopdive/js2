// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node v24.24.0, src/node_url_pattern.cc. Both internal/url and url
// re-export this binding, including in programs without a host URLPattern.
const { library } = requireBuiltin;
const { compile } = library.internalBinding("url_pattern/component");
const { isSpecial, parseConstructor } = library.internalBinding("url_pattern/constructor");
const { encoders, parse, processInit, protocol } = library.internalBinding("url_pattern/input");
const keys = ["protocol", "username", "password", "hostname", "port", "pathname", "search", "hash"];
const dictionaryKeys = [
  "baseURL",
  "hash",
  "hostname",
  "password",
  "pathname",
  "port",
  "protocol",
  "search",
  "username",
];
const patterns = new WeakMap();
const object = (value) => value !== null && (typeof value === "object" || typeof value === "function");

function fail(message, code = "ERR_INVALID_ARG_TYPE") {
  const err = new TypeError(message);
  err.code = code;
  throw err;
}

function readInput(value, message) {
  if (typeof value === "string") return value.toWellFormed();
  if (value == null) return {};
  if (!object(value)) fail(message);
  // Read once, in the binding's observable order, before handling parse
  // failures. Exceptions thrown in user-supplied getters propagate.
  const dict = {};
  for (const key of dictionaryKeys) {
    const field = value[key];
    if (typeof field === "string") dict[key] = field.toWellFormed();
  }
  return dict;
}

function components(input, base, ignoreCase) {
  if (typeof input !== "string" && base !== undefined) throw new TypeError("Unexpected base URL");
  const init = processInit(typeof input === "string" ? parseConstructor(input, base) : input, true);
  const scheme = compile(init.protocol ?? "*", protocol, "", false);
  const standard = isSpecial(scheme);
  const host = init.hostname ?? "*";
  const encode = encoders(host.startsWith("[") || host.startsWith("\\[") || host.startsWith("{["), !standard, true);
  const data = { protocol: scheme, hasRegExpGroups: scheme.hasRegExpGroups };
  for (const key of keys) {
    if (key === "protocol") continue;
    const delimiter = key === "hostname" ? "." : key === "pathname" && standard ? "/" : "";
    const fold = ignoreCase && (key === "pathname" || key === "search" || key === "hash");
    const component = compile(init[key] ?? "*", encode[key], delimiter, fold);
    data[key] = component;
    if (component.hasRegExpGroups) data.hasRegExpGroups = true;
  }
  return data;
}

function URLPattern() {
  if (!new.target) fail("Cannot call constructor without `new`", "ERR_CONSTRUCT_CALL_REQUIRED");
  const input = readInput(arguments[0], "Input must be an object or a string");
  const second = arguments[1];
  let base;
  let options;
  if (arguments.length >= 3) {
    if (second != null && typeof second !== "string") fail("second argument must be a string");
    base = String(second).toWellFormed();
    options = arguments[2];
    if (options != null && !object(options)) fail("options must be an object");
  } else if (typeof second === "string") base = second.toWellFormed();
  else if (second == null || object(second)) options = second;
  else fail("second argument must be a string or object");
  const ignoreCase = !!options?.ignoreCase;
  try {
    patterns.set(this, components(input, base, ignoreCase));
  } catch {
    fail("Failed to construct URLPattern", "ERR_INVALID_URL_PATTERN");
  }
}

function state(receiver) {
  const data = patterns.get(receiver);
  if (!data) throw new TypeError("Illegal invocation");
  return data;
}

function capture(component, input, match) {
  const groups = Object.create({});
  for (let i = component.names.length - 1; i >= 0; i--) {
    Object.defineProperty(groups, component.names[i], {
      value: match[i + 1],
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return { groups, input };
}

function matchURL(receiver, value, base, test) {
  const data = state(receiver);
  const input = readInput(value, "URLPattern input needs to be a string or an object");
  if (base !== undefined) {
    if (base !== null && typeof base !== "string") fail("baseURL must be a string");
    base = String(base).toWellFormed();
    if (typeof input !== "string")
      fail(test ? "Failed to test URLPattern" : "Failed to exec URLPattern", "ERR_OPERATION_FAILED");
  }
  let parsed;
  try {
    parsed = typeof input === "string" ? parse(input, base) : processInit(input, false);
  } catch {
    return test ? false : null;
  }
  if (test) return keys.every((key) => data[key].regexp.test(parsed[key]));
  const result = Object.create(null);
  // Node's result keys are enumerable in this order.
  for (const key of ["hash", "hostname", "inputs", "password", "pathname", "port", "protocol", "search", "username"]) {
    if (key === "inputs") {
      result.inputs = base === undefined ? [input] : [input, base];
      continue;
    }
    const component = data[key];
    const match = component.regexp.exec(parsed[key]);
    if (match === null) return null;
    result[key] = capture(component, parsed[key], match);
  }
  return result;
}

for (let index = 0; index < keys.length; index++) {
  const key = keys[index];
  Object.defineProperty(URLPattern.prototype, key, {
    enumerable: true,
    get() {
      return state(this)[key].pattern;
    },
  });
}
Object.defineProperty(URLPattern.prototype, "hasRegExpGroups", {
  enumerable: true,
  get() {
    return state(this).hasRegExpGroups;
  },
});
Object.assign(URLPattern.prototype, {
  exec() {
    return matchURL(this, arguments[0], arguments[1], false);
  },
  test() {
    return matchURL(this, arguments[0], arguments[1], true);
  },
});
Object.defineProperty(URLPattern.prototype, Symbol.toStringTag, { value: "URLPattern", configurable: true });
module.exports.URLPattern = URLPattern;
