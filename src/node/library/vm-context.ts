// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The vm module owns the association from a contextified object to its realm.
 * DONT_CONTEXTIFY instead exposes the realm's global object itself. */
import { sloppyScriptOrError } from "../../frontend/eval/script.js";
import { STANDALONE_GLOBAL_NAMES } from "../../ir/program/builtin-prototype-keys.js";
import { REALM_CODE_STOP } from "../../ir/program/dynamic-realm-code.js";
import { CREATE_REALM_ENTRY } from "../../ir/program/host-realm-entry.js";
import { withRealmCode } from "../../ir/realm/realm-code-text.js";
import { LOADER_EXPORT } from "../../shared/contracts/cjs-loader-abi.js";
import { LIBRARY_FILE } from "../contracts/node-library-files.js";

export interface VmUses {
  readonly bodies: Set<string>;
  readonly methods: Set<string>;
  loaded: boolean;
}

/** With `besideNodes` other files of the program have Node's own `vm`: each of the two knows the contexts of both. */
const check = (besideNodes: boolean) => `
${besideNodes ? `import { load } from ${JSON.stringify(LIBRARY_FILE)};\nconst nodes = load("vm");` : ""}
const contexts = new WeakMap();
const lookup = contexts.get.bind(contexts);
const remember = ${besideNodes ? "(object, realm) => { nodes.createContext(object); contexts.set(object, realm); }" : "contexts.set.bind(contexts)"};
export function isContext(sandbox) {
  if (sandbox === null || typeof sandbox !== "object") return ${REALM_CODE_STOP};
  return ${besideNodes ? "nodes.isContext(sandbox)" : "lookup(sandbox) !== undefined"};
}
`;

function allocate(count: number, key: "realm" | "sandbox") {
  return `${key === "realm" ? "const " : ""}realm = ${CREATE_REALM_ENTRY}(${count});
    remember(${key},realm);`;
}

function runInNewContext(count: number, bodies: ReadonlySet<string>) {
  return `
const setGlobal = Reflect.set;
export function runInNewContext(code, sandbox) {
  if (arguments.length === 1) sandbox = {};
  if (sandbox === null || typeof sandbox !== "object") return ${REALM_CODE_STOP};
  let realm = lookup(sandbox);
  if (!realm) { ${allocate(count, "sandbox")} }
  ${[...bodies].join("\n")}
  return ${REALM_CODE_STOP};
}
`;
}

const create = (count: number) => `
const direct = Symbol("vm_context_no_contextify");
export const constants = Object.freeze(Object.assign(Object.create(null), { DONT_CONTEXTIFY: direct }));
export function createContext(sandbox) {
  if (sandbox !== direct || arguments.length !== 1) return ${REALM_CODE_STOP};
  ${allocate(count, "realm")}
  return realm;
}
`;

/** Only an identifier naming an existing intrinsic or the expression `this`.
 * Read the current property, even after reassignment. Never evaluate text
 * with the caller's eval or expose a contextified sandbox as its global. */
function readGlobal() {
  const names = STANDALONE_GLOBAL_NAMES.filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
  return `
// One string of data. Separate literal keys would pull in every optional realm library.
const globals = new Set(${JSON.stringify(names.join(" "))}.split(" "));
const known = globals.has.bind(globals);
export function runInContext(code, context, options) {
  if (lookup(context) !== context || !context) return ${REALM_CODE_STOP};
  if (options !== undefined) {
    if (options.filename !== undefined && typeof options.filename !== "string") return ${REALM_CODE_STOP};
    if (options.lineOffset !== undefined && (options.lineOffset | 0) !== options.lineOffset) return ${REALM_CODE_STOP};
    if (options.displayErrors !== undefined && typeof options.displayErrors !== "boolean") return ${REALM_CODE_STOP};
  }
  if (code === "this") return context;
  if (!known(code) || !(code in context)) return ${REALM_CODE_STOP};
  return context[code];
}
`;
}

export function vmSource(file: string, count: number, uses: VmUses, besideNodes = false): string {
  const parts = ["// @ts-nocheck", check(besideNodes)];
  const methods = uses.methods;
  if (uses.bodies.size) parts.push(runInNewContext(count, uses.bodies));
  if (methods.has("createContext")) parts.push(create(count));
  if (methods.has("runInContext")) parts.push(readGlobal());
  parts.push(`const vm = { ${[...methods].join(", ")} }; export default vm;`);
  if (uses.loaded) parts.push(`export function ${LOADER_EXPORT}() { return vm; }`);
  return withRealmCode(file, parts.join("\n"), sloppyScriptOrError);
}
