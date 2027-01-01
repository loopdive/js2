// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The vm module owns the association from a contextified object to its realm.
 * DONT_CONTEXTIFY instead exposes the realm's global object itself. */
import { sloppyScriptOrError } from "../frontend/eval/script.js";
import { STANDALONE_GLOBAL_NAMES } from "../ir/program/builtin-prototype-keys.js";
import { REALM_CODE_STOP } from "../ir/program/dynamic-realm-code.js";
import { CREATE_REALM_ENTRY } from "../ir/program/host-realm-entry.js";
import { withRealmCode } from "../ir/realm/realm-code-text.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import { LIBRARY_FILE } from "../shared/contracts/node-library-files.js";

export interface VmUses {
  readonly bodies: Set<string>;
  readonly reused: Set<string>;
  readonly methods: Set<string>;
  loaded: boolean;
}

/** With `besideNodes` other files of the program have Node's own `vm`: each of the two knows the contexts of both. */
const check = (besideNodes: boolean) => `
${besideNodes ? `import { load } from ${JSON.stringify(LIBRARY_FILE)};\nconst nodes = load("vm");` : ""}
const contexts = new WeakMap();
const lookup = contexts.get.bind(contexts);
const remember = ${besideNodes ? "(object, realm) => { nodes.createContext(object); contexts.set(object, realm); }" : "contexts.set.bind(contexts)"};
function invalid(message) {
  const error = new TypeError(message);
  error.code = "ERR_INVALID_ARG_TYPE";
  throw error;
}
function validate(sandbox) {
  if (sandbox !== null && typeof sandbox === "object") return;
  const kind = typeof sandbox;
  const received = sandbox == null ? String(sandbox) : kind === "function" ? "function " + sandbox.name :
    "type " + kind + " (" + (kind === "string" ? "'" + sandbox + "'" : String(sandbox)) + ")";
  invalid('The "object" argument must be of type object. Received ' + received);
}
export function isContext(sandbox) {
  validate(sandbox);
  return ${besideNodes ? "nodes.isContext(sandbox)" : "lookup(sandbox) !== undefined"};
}
`;

/** Programs that only register and check objects do not need a realm copy. */
const registry = (count: number, scripts: boolean) => `
function ensure(sandbox) {
  validate(sandbox);
  let realm = lookup(sandbox);
  if (!realm) {
    realm = ${scripts ? `${CREATE_REALM_ENTRY}(${count})` : "true"};
    remember(sandbox, realm);
  }
  return realm;
}
`;

const runInNewContext = (bodies: ReadonlySet<string>) => `
export function runInNewContext(code, sandbox) {
  if (arguments.length === 1) sandbox = {};
  const realm = ensure(sandbox);
  ${[...bodies].join("\n")}
  return ${REALM_CODE_STOP};
}
`;

const create = (count: number, direct: boolean) => `
${
  direct
    ? `const direct = Symbol("vm_context_no_contextify");
export const constants = Object.freeze(Object.assign(Object.create(null), { DONT_CONTEXTIFY: direct }));`
    : ""
}
export function createContext(sandbox = {}) {
  ${
    direct
      ? `if (sandbox === direct) {
    const realm = ${CREATE_REALM_ENTRY}(${count});
    remember(realm, realm);
    return realm;
  }`
      : ""
  }
  ensure(sandbox);
  return sandbox;
}
`;

/** A contextified global holds data writes even after the caller deletes
 * a sandbox property. Accessors handle the write themselves. Keep that
 * state private, including on frozen objects and null-prototype sandboxes. */
const globals = `
const stored = new WeakMap();
const descriptor = Object.getOwnPropertyDescriptor;
const put = Reflect.set;
function globalOwner(sandbox, key) {
  if (key in sandbox) return sandbox;
  const own = stored.get(sandbox);
  return own && key in own ? own : undefined;
}
function setGlobal(sandbox, key, value) {
  const prop = descriptor(sandbox, key);
  const updated = put(sandbox, key, value);
  if (lookup(sandbox) === sandbox) return updated;
  if (prop && !("value" in prop)) return true;
  let own = stored.get(sandbox);
  if (prop && !prop.writable && !(own && key in own)) return false;
  if (!own) {
    own = Object.create(null);
    stored.set(sandbox, own);
  }
  own[key] = value;
  return true;
}
`;

/** Only DONT_CONTEXTIFY can expose the realm global as the value of this. */
function runInContext(bodies: ReadonlySet<string>) {
  const names = STANDALONE_GLOBAL_NAMES.filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
  return `
// One string of data. Separate literal keys would pull in every optional realm library.
const globals = new Set(${JSON.stringify(names.join(" "))}.split(" "));
const known = globals.has.bind(globals);
export function runInContext(code, sandbox, options) {
  validate(sandbox);
  const realm = lookup(sandbox);
  if (!realm) invalid('The "contextifiedObject" argument must be an vm.Context.');
  if (options !== undefined) {
    if (options.filename !== undefined && typeof options.filename !== "string") return ${REALM_CODE_STOP};
    if (options.lineOffset !== undefined && (options.lineOffset | 0) !== options.lineOffset) return ${REALM_CODE_STOP};
    if (options.displayErrors !== undefined && typeof options.displayErrors !== "boolean") return ${REALM_CODE_STOP};
  }
  if (code === "globalThis" && realm !== sandbox && code in sandbox) return sandbox[code];
  if (code === "this" || code === "globalThis") return realm === sandbox ? realm : ${REALM_CODE_STOP};
  ${[...bodies].join("\n")}
  if (!known(code)) return ${REALM_CODE_STOP};
  if (code in sandbox) return sandbox[code];
  if (code in realm) return realm[code];
  return ${REALM_CODE_STOP};
}
`;
}

export function vmSource(file: string, count: number, uses: VmUses, besideNodes = false): string {
  const parts = ["// @ts-nocheck", check(besideNodes)];
  const methods = uses.methods;
  const scripts = methods.has("runInContext") || methods.has("runInNewContext");
  if (uses.reused.size || uses.bodies.size) parts.push(globals);
  if (uses.bodies.size || methods.has("createContext")) parts.push(registry(count, scripts));
  if (uses.bodies.size) parts.push(runInNewContext(uses.bodies));
  if (methods.has("createContext")) parts.push(create(count, methods.has("constants")));
  if (methods.has("runInContext")) parts.push(runInContext(uses.reused));
  parts.push(`const vm = { ${[...methods].join(", ")} }; export default vm;`);
  if (uses.loaded) parts.push(`export function ${LOADER_EXPORT}() { return vm; }`);
  return withRealmCode(file, parts.join("\n"), sloppyScriptOrError);
}
