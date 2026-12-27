// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "Array.isArray": `var f = Array.isArray; var g = Array.isArray;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "isArray") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Object.keys) { throw "#sibling"; }`,
  "Array.from": `var f = Array.from; var g = Array.from;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "from") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Object.keys) { throw "#sibling"; }`,
  "Array.of": `var f = Array.of; var g = Array.of;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "of") { throw "#name"; }
       if (f.length !== 0) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Object.keys) { throw "#sibling"; }`,
  "Object.defineProperty": `var f = Object.defineProperty; var g = Object.defineProperty;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "defineProperty") { throw "#name"; }
       if (f.length !== 3) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.defineProperties": `var f = Object.defineProperties; var g = Object.defineProperties;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "defineProperties") { throw "#name"; }
       if (f.length !== 2) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.getOwnPropertyDescriptor": `var f = Object.getOwnPropertyDescriptor; var g = Object.getOwnPropertyDescriptor;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "getOwnPropertyDescriptor") { throw "#name"; }
       if (f.length !== 2) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.getOwnPropertyNames": `var f = Object.getOwnPropertyNames; var g = Object.getOwnPropertyNames;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "getOwnPropertyNames") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.getPrototypeOf": `var f = Object.getPrototypeOf; var g = Object.getPrototypeOf;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "getPrototypeOf") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.setPrototypeOf": `var f = Object.setPrototypeOf; var g = Object.setPrototypeOf;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "setPrototypeOf") { throw "#name"; }
       if (f.length !== 2) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.keys": `var f = Object.keys; var g = Object.keys;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "keys") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.values": `var f = Object.values; var g = Object.values;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "values") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.entries": `var f = Object.entries; var g = Object.entries;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "entries") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.assign": `var f = Object.assign; var g = Object.assign;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "assign") { throw "#name"; }
       if (f.length !== 2) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.is": `var f = Object.is; var g = Object.is;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "is") { throw "#name"; }
       if (f.length !== 2) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.hasOwn": `var f = Object.hasOwn; var g = Object.hasOwn;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "hasOwn") { throw "#name"; }
       if (f.length !== 2) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.isExtensible": `var f = Object.isExtensible; var g = Object.isExtensible;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "isExtensible") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.preventExtensions": `var f = Object.preventExtensions; var g = Object.preventExtensions;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "preventExtensions") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.seal": `var f = Object.seal; var g = Object.seal;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "seal") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.isSealed": `var f = Object.isSealed; var g = Object.isSealed;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "isSealed") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.freeze": `var f = Object.freeze; var g = Object.freeze;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "freeze") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  "Object.isFrozen": `var f = Object.isFrozen; var g = Object.isFrozen;
       if (typeof f !== "function") { throw "#typeof"; }
       if (f.name !== "isFrozen") { throw "#name"; }
       if (f.length !== 1) { throw "#length"; }
       if (f !== g) { throw "#identity"; }
       if (f === Array.isArray) { throw "#sibling"; }`,
  primitiveCall: `if (Object.getPrototypeOf(1) !== Number.prototype) { throw "#1"; }`,
  stringCall: `if (Object.getPrototypeOf("a") !== String.prototype) { throw "#2"; }`,
  nullProtoCall: `var o = Object.create(null); if (Object.getPrototypeOf(o) !== null) { throw "#3"; }`,
  functionCall: `if (Object.getPrototypeOf(function () {}) !== Function.prototype) { throw "#4"; }`,
  furtherRead: `if (Object.keys.length !== 1) { throw "#6"; }`,
  absentMember: `if (typeof Object.nope !== "undefined") { throw "#7"; }`,
  unmeasured: `if (typeof Object.groupBy !== "function") { throw "#8"; }`,
  legacyWrongLength: `var f = Object.create; if (typeof f !== "function") { throw "#11"; }`,
  write: `var saved = Object.keys; Object.keys = saved; if (Object.keys !== saved) { throw "#9"; }`,
  viaAlias: `var O = Object; if (typeof O.keys !== "function") { throw "#10"; }`,
};

describe("#7189 static method values off ambient namespace intrinsics", () => {
  itCompletesAsNode(SCRIPTS);
});
