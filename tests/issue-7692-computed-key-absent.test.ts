// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7692 — on the Prepared path a run-time string key the receiver's chain lacks is an ordinary absent key (a read
// answers `undefined`, a write creates it, a delete answers `true`), unless a member the realm left out of a built-in
// object would answer it in the realm's stead (`js.object.unheld`): then the access is the run-time abort, never a
// wrong answer. A read counts such a member anywhere on the chain; a write one of the receiver's own or one that would
// stop it creating the receiver's own property (`__proto__`); a delete only one of the receiver's own. V8's own `stack`
// counts on an error, and (#8960) on an object made from one for a read and a write, (#8827) its other error keys on the Error constructor.
//
// Each program computes the string `out` and is checked against node in a fresh realm, with a wrong answer that must
// throw (tests/helpers/prepared-node-agreement.ts). Sub-checks are batched per program: each compile costs seconds.
// The keys `js.object.unheld` tests are checked against what the kernel seeds, for several realms.
import { describe, expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import {
  modelledRow,
  NATIVE_REALM_CATALOG,
  NATIVE_VALUE_INTRINSICS,
  OBJECT_PROTOTYPE_ID,
} from "../src/runtime/contracts/native-realm-catalog.js";
import {
  heldCatalogRows,
  heldValueIds,
  unheldKeysOf,
  type NativeRealmDescription,
} from "../src/ir/program/native-realm-requirements.js";
import { V8_ERROR_KEYS } from "../src/ir/program/builtin-prototype-keys.js";
import {
  familyObjects,
  familyProperties,
  isRootMethod,
  realmEntryOf,
} from "../src/backend/wasmgc/program/native-realm-families.js";

const SLOW = 300_000;
const UNPINNED_KEY =
  "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
const aborts = (body: string, reason?: string) => abortsAtRunTime(body, runnerOptions(), reason, freshRealmOut);

/** The run-time key `text`, built from its characters so no constant key of the program spells it. */
const runTimeKey = (name: string, text: string) =>
  `var ${name} = String.fromCharCode(${[...text].map((c) => c.charCodeAt(0)).join(", ")});`;

describe("#7692 — an absent run-time key agrees with node", () => {
  it.each([
    [
      "a dictionary: write, overwrite, read, a missing key, hasOwnProperty, delete",
      `var d = {};
function put(k, v) { d[k] = v; } function get(k) { return d[k]; } function del(k) { return delete d[k]; }
put("a", 1); put("b", 2); put("a", 3);
var out = get("a") + "," + get("b") + "," + String(get("c")) + "," + d.hasOwnProperty("a") + d.hasOwnProperty("c")
  + "," + del("zz") + del("b") + String(get("b")) + d.hasOwnProperty("b");`,
    ],
    [
      "an Error-family reserved name even when an ordinary object owns the data",
      `function get(r, k) { return r[k]; }
var e = new Error("m"), own = {};
${runTimeKey("k", "stack")}
Object.defineProperty(own, k, { value: 31 });
var out = e.message + ":" + String(get(own, k));`,
    ],
    [
      "a pinned Array.prototype.map shadows a property on Object.prototype",
      `function put(o, k) { o[k] = 77; } function read(o, k) { return o[k]; }
put(Object.prototype, "map"); var out = typeof read([], "map");`,
    ],
    [
      "a property behind a built-in object that holds no member of that name is inherited through it",
      `function put(o, k) { o[k] = 77; } function read(o, k) { return o[k]; }
put(Object.prototype, "zzz");
var out = String(read([], "zzz")) + read({}, "zzz") + read(function () {}, "zzz");`,
    ],
    [
      "keys named like Object.prototype's members: written, then read back as own properties",
      `var d = {}; function put(k, v) { d[k] = v; } function get(k) { return d[k]; }
put("toString", 1); put("hasOwnProperty", 2); put("constructor", 3); put("valueOf", 4);
var out = "" + get("toString") + get("hasOwnProperty") + get("constructor") + get("valueOf");`,
    ],
    [
      "a held member read by a run-time key",
      `var d = {}; function get(k) { return d[k]; }
var out = typeof get("hasOwnProperty") + String(d.hasOwnProperty("x"));`,
    ],
    [
      "(#8960) `stack` on objects that are no errors, and an error's own one the program wrote",
      `function get(r, k) { return r[k]; } function put(r, k, v) { r[k] = v; } ${runTimeKey("k", "stack")}
var d = {}, a = [1], f = function () {}, e = new Error("m");
var out = String(get(d, k)) + get(a, k) + get(f, k) + get(Error.prototype, k);
put(d, k, 5); put(a, k, 6); out += get(d, k) + get(a, k) + String(delete d[k]) + get(d, k);
e.stack = "own"; out += get(e, k) + e.message;`,
    ],
    [
      "numeric-string keys on objects and arrays",
      `var o = {}, a = [9]; function put(r, k, v) { r[k] = v; } function get(r, k) { return r[k]; }
put(o, "1", "a"); put(o, "01", "b"); put(o, "1.5", "c"); put(o, "-0", "d");
put(a, "1", "e"); put(a, "01", "f"); put(a, "1.5", "g"); put(a, "-0", "h");
var out = get(o, "1") + get(o, 1) + get(o, "01") + get(o, 1.5) + get(o, "-0") + String(get(o, 0)) + "|"
  + get(a, 1) + get(a, "01") + get(a, "1.5") + get(a, "-0") + get(a, -0) + a.length + String(get(a, "02"));`,
    ],
    [
      "array and function receivers with an absent ordinary key",
      `var a = [1], f = function () {}; function get(r, k) { return r[k]; } function put(r, k, v) { r[k] = v; }
${runTimeKey("z", "zzz")}
var out = String(get(a, z)) + String(get(f, z)); put(a, z, 1); put(f, z, 2); out += get(a, z) + get(f, z);`,
    ],
    [
      "a user prototype chain and an Object.create(null) dictionary",
      `function P() {} P.prototype.x = 1; var o = new P(); var n = Object.create(null);
function get(r, k) { return r[k]; } function put(r, k, v) { r[k] = v; }
put(n, "toString", "t"); put(n, "a", "b"); put(o, "y", 2);
var out = get(o, "x") + "," + get(o, "y") + "," + String(get(o, "w")) + "," + String(get(P.prototype, "y"))
  + "," + get(n, "toString") + get(n, "a") + String(get(n, "c"));`,
    ],
    [
      "an acorn-shaped keyword table",
      `var keywords = {}; function TokenType(label) { this.label = label; }
function kw(name) { return keywords[name] = new TokenType(name); }
var words = ["with", "catch", "map", "constructor", "if", "toString"];
for (var i = 0; i < words.length; i++) kw(words[i]);
function look(name) { var t = keywords[name]; if (t === undefined) return "-"; return t.label; }
var out = look("with") + look("catch") + look("map") + look("constructor") + look("toString") + look("nope");`,
    ],
    [
      "a member the program spells, before a property of that name further on the chain",
      `function put(o, k) { o[k] = 77; } function read(o, k) { return o[k]; }
put(Object.prototype, "map"); var out = typeof read([], "map") + read({}, "map");`,
    ],
    // OrdinaryDelete reads only the receiver's own property (§10.1.10.1): an inherited member left out is no matter.
    [
      "a delete of an inherited member's key the realm left out",
      `var o = {}, a = [1]; ${runTimeKey("k", "toString")} ${runTimeKey("m", "map")}
var out = String(delete o[k]) + String(delete a[m]);`,
    ],
    // An inherited writable data property does not stop OrdinarySet creating the receiver's own (§10.1.9.2 step 2).
    [
      "a write over an inherited member the realm left out, past the root",
      `var a = [1]; ${runTimeKey("k", "map")} a[k] = 5; var out = String(a[k]) + a.hasOwnProperty(k);`,
    ],
  ])("%s", async (_label, body) => agrees(body), SLOW);
});

describe("#7692 — a run-time key naming a member the realm left out aborts", () => {
  it.each([
    ["Object.prototype's toString", `var d = {}; ${runTimeKey("k", "toString")} var out = typeof d[k];`],
    ["Object.prototype's constructor", `var d = {}; ${runTimeKey("k", "constructor")} var out = typeof d[k];`],
    ["Object.prototype's valueOf", `var d = {}; ${runTimeKey("k", "valueOf")} var out = typeof d[k];`],
    [
      "a __proto__ write (an accessor, never an own data property)",
      `var d = {}; ${runTimeKey("k", "__proto__")} d[k] = { z: 1 }; var out = String(d.z);`,
    ],
    [
      "an Array.prototype method the program does not spell",
      `var a = [1]; ${runTimeKey("k", "map")} var out = typeof a[k];`,
    ],
    [
      "a Function.prototype method the program does not spell",
      `var f = function () {}; ${runTimeKey("k", "apply")} var out = typeof f[k];`,
    ],
    // Build the key at run time so the realm cannot pin Array.prototype.map from a literal.
    [
      "a read past a left-out member to a property the chain holds further on",
      `function put(o, k) { o[k] = 77; } function read(o, k) { return o[k]; }
${runTimeKey("k", "map")} put(Object.prototype, k); var out = typeof read([], k);`,
    ],
    ["a __proto__ read (an accessor)", `var d = {}; ${runTimeKey("k", "__proto__")} var out = typeof d[k];`],
    // On the built-in object itself the write would replace the left-out member, keeping its attributes, and the
    // delete would remove it.
    [
      "a write of a member the realm left out of the receiver itself",
      `var p = Array.prototype; ${runTimeKey("k", "map")} p[k] = 1; var out = String(p[k]);`,
    ],
    [
      "a delete of a member the realm left out of the receiver itself",
      `${runTimeKey("k", "map")} var out = String(delete Array.prototype[k]);`,
    ],
    // V8's own error keys, which node answers and the realm (the specification) lacks: (#8686) `stack` where the source
    // does not spell it, so the realm leaves its accessor out.
    ["an error's V8 stack", `var e = new Error("m"); ${runTimeKey("k", "stack")} var out = typeof e[k];`],
    [
      "the Error constructor's V8 static that the realm does not hold",
      `function get(r, k) { return r[k]; } var out = typeof get(Error, "prepareStackTrace");`,
    ],
    [
      "a write of an error's V8 stack",
      `var e = new Error("m"); ${runTimeKey("k", "stack")} e[k] = "x"; var out = e.message;`,
    ],
    [
      "(#8960) an error's V8 stack, read through an object made from it",
      `var o = Object.create(new Error("m")); ${runTimeKey("k", "stack")} var out = typeof o[k];`,
    ],
    [
      "(#8960) an error's V8 stack, an accessor, written through an object made from it",
      `var o = Object.create(new Error("m")); ${runTimeKey("k", "stack")} o[k] = "x"; var out = Object.keys(o).join();`,
    ],
    [
      "a delete of an error's V8 stack",
      `var e = new Error("m"); ${runTimeKey("k", "stack")} var out = String(delete e[k]);`,
    ],
  ])("%s", async (_label, body) => aborts(body, UNPINNED_KEY), SLOW);

  // The realm holds Array.prototype's `map`, whose key the source spells: it answers before Object.prototype's.
  it(
    "a read of a member the source spells, before one of its name further along the chain",
    () =>
      agrees(`function put(o, k) { o[k] = 77; } function read(o, k) { return o[k]; }
put(Object.prototype, "map"); var out = typeof read([], "map"); delete Object.prototype.map;`),
    SLOW,
  );

  // Outside #7692: `in` with a run-time key is answered at its own site (main answers it since), without `js.object.unheld`.
  it(
    "`k in o` with a run-time key (answered at its own site)",
    () => agrees(`function has(o, k) { return k in o; } ${runTimeKey("k", "a")} var out = String(has({ a: 1 }, k));`),
    SLOW,
  );

  // An identity-only object (a constructor) aborts in the kernel on an own miss, before the realm is asked. (`Math` is
  // no value on the Prepared path: a computed read of it is refused before it runs.)
  it.each(["Array", "Object"])(
    "%s with an absent key",
    (ctor) => aborts(`${runTimeKey("k", "zzz")} var out = String(${ctor}[k]);`),
    SLOW,
  );
});

const catalogRow = (id: string) => modelledRow(NATIVE_REALM_CATALOG.intrinsics.find((row) => row.id === id)!);

/** A realm holding the values `ids`, whose program asks `js.object.unheld`: only the fields the derivations read. */
function realm(ids: readonly string[], restrictedFunctionAccessors: boolean): NativeRealmDescription {
  const intrinsics = NATIVE_VALUE_INTRINSICS.filter((id) => ids.includes(id));
  if (intrinsics.length !== ids.length) throw Error("a value id the realm cannot hold");
  return {
    catalog: NATIVE_REALM_CATALOG,
    intrinsics,
    restrictedFunctionAccessors,
    features: ["js.object.unheld"],
    intrinsicSelectors: [],
  } as unknown as NativeRealmDescription;
}

/** The string keys the kernel seeds on each object of `description`, as `beginRealm` (native-realm.ts) builds them. */
function seededKeys(description: NativeRealmDescription): ReadonlyMap<string, ReadonlySet<string>> {
  const held = heldCatalogRows(description);
  const entryOf = realmEntryOf(description, heldValueIds(description));
  const seeded = new Map<string, Set<string>>();
  const add = (id: string, keys: readonly string[]) => seeded.set(id, new Set([...(seeded.get(id) ?? []), ...keys]));
  // A function value: the kernel's own `length` and `name`, and its row's held properties.
  for (const row of held)
    if (row.callable && entryOf(row.id) !== undefined)
      add(row.id, [
        "length",
        "name",
        ...familyProperties(row, entryOf, description.restrictedFunctionAccessors).map(({ key }) => key),
      ]);
  const { objects = [], root = [] } = familyObjects(held, entryOf, description);
  for (const { id, properties } of objects)
    add(
      id,
      properties.map(({ key }) => key),
    );
  // The root: its family members' keys, and (#7580) those of the methods of every realm's root held as values.
  const methods = catalogRow(OBJECT_PROTOTYPE_ID).properties.flatMap(({ key, ...property }) => {
    const method = property.kind === "data" && property.value.kind === "intrinsic" ? property.value.id : "";
    const row = held.find(({ id }) => id === method);
    return row && isRootMethod(held, row) && entryOf(row.id) !== undefined ? [key.value] : [];
  });
  add(OBJECT_PROTOTYPE_ID, [...root.map(({ key }) => key), ...methods]);
  return seeded;
}

describe("#7692 — the unheld keys are exactly the catalog keys the kernel does not seed", () => {
  it.each([
    ["the bootstrap alone", realm([], false)],
    [
      "Object and Function with root methods and Function.prototype's accessors",
      realm(
        [
          "%Object%",
          OBJECT_PROTOTYPE_ID,
          "%Object.prototype.toString%",
          "%Object.prototype.hasOwnProperty%",
          "%Function%",
          "%Function.prototype.call%",
        ],
        true,
      ),
    ],
    [
      "errors, arrays and String wrappers",
      realm(
        [
          "%Error%",
          "%TypeError%",
          "%RangeError%",
          "%Error.prototype.toString%",
          "%String%",
          "%String.prototype%",
          "%String.prototype.valueOf%",
          "%String.prototype.toString%",
          "%Array%",
          "%Array.prototype%",
          "%Array.isArray%",
          "%Array.prototype.join%",
        ],
        false,
      ),
    ],
  ])("%s", (_label, description) => {
    const unheld = unheldKeysOf(description)!;
    const left = new Map(unheld.objects.map(({ object, keys }) => [object, keys]));
    const seeded = seededKeys(description);
    const values = heldValueIds(description);
    // V8's keys of the Error constructor (#8827), which its row does not list.
    const engines = (id: string): readonly string[] => (id === "%Error%" ? [...V8_ERROR_KEYS] : []);
    // For each held object: (keys the kernel seeds) and (unheld keys) are disjoint, and together the row's string keys.
    for (const row of heldCatalogRows(description)) {
      if (row.identityOnly || !values.has(row.id)) continue;
      const [own, out] = [seeded.get(row.id) ?? new Set<string>(), left.get(row.id) ?? []];
      expect(
        out.filter((key) => own.has(key)),
        row.id,
      ).toEqual([]);
      expect(new Set([...own, ...out]), row.id).toEqual(
        new Set([
          ...catalogRow(row.id).properties.flatMap(({ key }) => (key.kind === "string" ? [key.value] : [])),
          ...engines(row.id),
        ]),
      );
    }
    // The keys that stop an inherited write come first: an accessor's or a read-only data property's.
    for (const { object, keys, blocking } of unheld.objects) {
      const blocks = keys.map((name) => {
        if (engines(object).includes(name)) return false;
        const property = catalogRow(object).properties.find(({ key }) => key.value === name)!;
        return property.kind === "accessor" || !property.writable;
      });
      expect(blocks, object).toEqual(keys.map((_key, index) => index < blocking));
    }
    expect(unheld.error).toEqual(values.has("%Error%") ? ["stack"] : []);
  });
});
