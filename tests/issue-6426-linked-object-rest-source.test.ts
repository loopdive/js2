// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6426: a function of another file takes an object apart with a rest property.
import { expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
export class R {
  constructor() { this.name = "R"; }
}
/** THE BUG: the option bag reaches the ctor through an object-rest binding. */
export class RestSrc {
  router;
  getPath;
  n;
  constructor(options = {}) {
    const { strict, ...rest } = options;
    Object.assign(this, rest);
  }
}
/** Same rest binding, read directly instead of copied — key vs value split. */
export class RestProbe {
  keys;
  val;
  constructor(options = {}) {
    const { strict, ...rest } = options;
    this.keys = Object.keys(rest).join("|");
    this.val = rest.router ? "has" : "no";
  }
}
/** CONTROL: no rest binding, the bag is assigned as it arrived. */
export class DirectSrc {
  router;
  constructor(options = {}) { Object.assign(this, options); }
}
/** CONTROL: a spread copy as the assign source. */
export class SpreadSrc {
  router;
  constructor(options = {}) { Object.assign(this, { ...options }); }
}
/** CONTROL: a plain field store off the bag. */
export class FieldSrc {
  router;
  constructor(options = {}) { this.router = options.router; }
}
/** Object.values of a consumer-minted struct, read inside the provider. */
export class ValuesProbe {
  types;
  constructor(options = {}) { this.types = Object.values(options).map((v) => typeof v).join(","); }
}
/** Object.entries of a consumer-minted struct, read inside the provider. */
export class EntriesProbe {
  pairs;
  constructor(options = {}) { this.pairs = Object.entries(options).map(([k, v]) => k + ":" + typeof v).join(","); }
}
/** Object.keys — names only, correct before the fix; pins that half in place. */
export class KeysProbe {
  keys;
  constructor(options = {}) { this.keys = Object.keys(options).join(","); }
}
`;

const PROBES = `
const nm = (v) => (v === null || v === undefined ? String(v) : String(v.name));

export function restObj() { return nm(new RestSrc({ router: new R() }).router); }
export function restFn() { return typeof new RestSrc({ getPath: (x) => x }).getPath; }
export function restNum() { return String(new RestSrc({ n: 7 }).n); }
export function restKeys() { const p = new RestProbe({ router: new R() }); return p.keys + "|" + p.val; }
export function restValues() { return new ValuesProbe({ a: 1, b: "s" }).types; }
export function restEntries() { return new EntriesProbe({ a: 1, b: "s" }).pairs; }

export function directObj() { return nm(new DirectSrc({ router: new R() }).router); }
export function spreadObj() { return nm(new SpreadSrc({ router: new R() }).router); }
export function fieldObj() { return nm(new FieldSrc({ router: new R() }).router); }
export function keysOnly() { return new KeysProbe({ a: 1, b: "s" }).keys; }
export function restExcludes() { const p = new RestProbe({ strict: 1, router: new R() }); return p.keys; }
export function restEmpty() { return new RestProbe({}).keys + "|" + new RestProbe({}).val; }
`;

const EXPECTED: Record<string, unknown> = {
  restObj: "R",
  restFn: "function",
  restNum: "7",
  restKeys: "router|has",
  restValues: "number,string",
  restEntries: "a:number,b:string",
  directObj: "R",
  spreadObj: "R",
  fieldObj: "R",
  keysOnly: "a,b",
  restExcludes: "router",
  restEmpty: "|no",
};

it("#6426 answers as Node", async () => {
  const exports = await exportsOfTwoFiles(
    PROVIDER,
    "R, RestSrc, RestProbe, DirectSrc, SpreadSrc, FieldSrc, ValuesProbe, EntriesProbe, KeysProbe",
    PROBES,
  );
  const answers = Object.keys(EXPECTED).map((name) => [name, exports[name]!()]);
  expect(Object.fromEntries(answers)).toEqual(EXPECTED);
});
