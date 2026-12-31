// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9753 — Each realm of a program has its own Intl, and a constructor of Intl takes its default prototype from the realm
// of `new.target`. A text with `const` runs in another realm.
import { describe, expect, it } from "vitest";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";
import { agreesInTwoRealms, OTHER, stopOf } from "./helpers/two-realms.js";

const SLOW = 300_000;

const PROTOTYPES = `
var out = "";
function known(object) {
  var found = Object.getPrototypeOf(object);
  return found === Intl.Locale.prototype ? "own" : found === Object.prototype ? "Object" : "none";
}
function Without() {}
Without.prototype = null;
out = [
  known(Reflect.construct(Intl.Locale, ["en"], Without)),
  known(new Intl.Locale("en")),
  Object.getPrototypeOf(Intl.Locale.prototype) === Object.prototype,
  Object.getPrototypeOf(Intl.Locale) === Function.prototype,
  new (class Mine extends Intl.Locale {})("de-DE").language,
].join();`;

/** Programs that name no member but Locale, since every other makes the compile larger. */
const CASES: Readonly<Record<string, string>> = {
  "has an Intl of its own in each realm": `
var third = $262.createRealm().global;
var realms = [globalThis, other, third];
({}).Object = 5;
out = realms.map((realm) => [
  realms.filter((each) => each.Intl.Locale === realm.Intl.Locale).length,
  new realm.Intl.Locale("de-Latn-DE").minimize() instanceof realm.Intl.Locale,
  new realm.Intl.Locale("en") instanceof realm.Object,
  realm.Intl.getCanonicalLocales("EN-us") instanceof realm.Array,
  Object.keys(realm).some((key) => key[0] === "I"),
].join()).join(";");
try { new other.Intl.Locale("not a tag"); } catch (error) { out += error instanceof other.RangeError; }`,
  "takes the default prototype from the realm of new.target": `
function realmOf(object) {
  var found = Object.getPrototypeOf(object);
  return found === Intl.Locale.prototype ? "own" : found === other.Intl.Locale.prototype ? "other" : "none";
}
var Theirs = new other.Function();
var made = [];
[undefined, null, 1, ""].forEach(function (prototype) {
  Theirs.prototype = prototype;
  made.push(realmOf(Reflect.construct(Intl.Locale, ["en"], Theirs)));
});
made.push(realmOf(Reflect.construct(Intl.Locale, ["en"], Theirs.bind(null))));
function Own() {}
Own.prototype = null;
made.push(realmOf(Reflect.construct(Intl.Locale, ["en"], Own)), realmOf(Reflect.construct(other.Intl.Locale, ["en"], Own)));
Theirs.prototype = Array.prototype;
made.push(Reflect.construct(Intl.Locale, ["en"], Theirs) instanceof Array);
out = made.join();`,
  "runs a text with const in another realm": `
var text = "const pair = [1, 2]; let sum = 0; pair.forEach((each) => { sum += each; }); sum";
out = [other.eval(text), other.eval(text), typeof other.pair, typeof sum].join();
out += $262.createRealm().evalScript("const single = []; single;") instanceof Array;`,
};

const STOP = expect.stringContaining("__js_value_unsupported");
const STOPS: Readonly<Record<string, string>> = {
  "a Script's const that a later text reads": `
var host = $262.createRealm();
host.evalScript("const kept = 1; kept");
host.evalScript("kept");`,
  "a Script's const that its global object has a property for": `
var host = $262.createRealm();
Object.defineProperty(host.global, "fixed", { value: 1, configurable: false });
host.evalScript("let fixed = 2; fixed");`,
  "a second evaluation of a Script's const": `
var host = $262.createRealm();
for (var i = 0; i < 2; i++) host.evalScript("const kept = 1; kept");`,
};

describe("#9753 Intl in every realm", () => {
  it("makes objects of Intl for a new.target without a prototype", () => agreesWithNode(PROTOTYPES), SLOW);

  for (const [title, body] of Object.entries(CASES)) it(title, () => agreesInTwoRealms(body), SLOW);

  for (const [title, body] of Object.entries(STOPS))
    it(`stops at ${title}`, async () => expect(await stopOf(OTHER + body)).toContainEqual(STOP), SLOW);
});
