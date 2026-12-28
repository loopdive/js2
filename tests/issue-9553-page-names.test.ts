// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9553) A program finds members of the page's objects by names that it only knows at run time, as JavaScript does.
import { JSDOM } from "jsdom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { runTimeNames } from "../src/ir-option/page-names.js";
import { ts } from "../src/ts-api.js";
import { build, run } from "./helpers/web-page.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

/** Each case answers a text. `join` keeps the names out of the program. */
const CASES: Record<string, string> = {
  "in, of what the object has": '["value" in input, join("val", "ue") in input, join("ta", "bIndex") in input]',
  "in, of what only another object has": '["value" in division, join("val", "ue") in division, "nope" in input]',
  "in, of what the program added": '(input.mine = 1, ["mine" in input, "mine" in division])',
  "in, of what every object has": '["toString" in input, "hasOwnProperty" in input]',
  "in the document and the window": '["querySelector" in document, "nope" in document, "nope" in window]',
  read: '[read(input, join("tag", "Name")), read(input, join("no", "pe"))]',
  "write that the page sees": '(write(input, join("class", "Name"), "a b"), input.getAttribute("class"))',
  "write that the program keeps": `(write(input, join("_", "own"), circular),
    [read(input, "_own") === circular, input._own.self === circular, delete input._own, "_own" in input])`,
  call: '(input[join("set", "Attribute")]("title", "t"), input[join("get", "Attribute")]("title"))',
  "a method apart from its object": 'read(input, join("get", "Attribute")).call(division, "id")',
  "a handler": `(write(division, join("on", "click"), () => { circular.clicked = "yes"; }), division.click(), circular.clicked)`,
  "a setting of a style": '(write(division.style, join("co", "lor"), "red"), division.getAttribute("style"))',
  "entries of a dataset": `(write(division.dataset, join("fo", "oBar"), 1), Object.assign(division.dataset, { b: 2 }),
    [division.getAttribute("data-foo-bar"), Object.keys(division.dataset), join("fo", "oBar") in division.dataset])`,
  "a deleted entry of a dataset":
    '(division.dataset.gone = "x", [delete division.dataset.gone, "gone" in division.dataset])',
  "listed entries of a dataset": `(() => {
    const found = [];
    for (const name in list.dataset) found.push(name);
    return [found, Object.entries(list.dataset), { ...list.dataset }.two, list.dataset.hasOwnProperty("one")];
  })()`,
  "what an element lists":
    "[Object.keys(document.createElement('i')), Object.assign(document.createElement('i'), { own: 1 }).own]",
  "as a text":
    '[String(input), "" + input, `${input}`, String(Object.assign(document.createElement("a"), { href: "https://example.test/a" }))]',
  "in collections":
    "[new Map([[input, 1]]).get(input), new Set([input, input]).size, [division, input].indexOf(input)]",
  "of its class":
    "[input instanceof HTMLInputElement, division instanceof HTMLInputElement, typeof input, Array.isArray(input)]",
  "a symbol": `(() => {
    const own = Symbol("own");
    const before = [Symbol.iterator in input, own in input];
    input[own] = 1;
    return [...before, own in input, input[own], delete input[own], own in input];
  })()`,
  "a method that the program replaces": `(() => {
    const element = document.createElement("i");
    const item = { tags: new Map([["a", 1]]) };
    element.remove = (given) => given === item && given.tags.get("a");
    write(element, join("cl", "ick"), () => item);
    element.toString = () => "mine";
    return [element.remove(item), element.click() === item, String(element)];
  })()`,
  "an accessor that the program defines": `(() => {
    const element = document.createElement("i");
    Object.defineProperty(element, "label", { set(value) { this.textContent = value; }, get() { return this === element; } });
    element.label = "L";
    return [element.textContent, element.label];
  })()`,
  "an object made from one of the page's": `(() => {
    const heir = Object.create(input);
    heir.its = 1;
    return ["its" in input, Object.keys(heir)];
  })()`,
  "a frozen object": `(() => {
    const element = Object.freeze(document.createElement("i"));
    return [Object.isFrozen(element), Object.keys(element)];
  })()`,
  "an entry with a method's name": `(() => {
    write(list.dataset, join("rem", "ove"), "x");
    const seen = [read(list.dataset, join("rem", "ove")), delete list.dataset.remove, typeof list.dataset.remove];
    document.createElement("i").remove();
    return seen;
  })()`,
  "an entry that the program defines again": `(() => {
    const { dataset } = document.createElement("i");
    dataset.z = "1";
    Object.defineProperty(dataset, "z", { value: "2", configurable: true, enumerable: true, writable: true });
    return Object.keys(dataset);
  })()`,
  "copies of a dataset": `(() => {
    const { one, ...rest } = list.dataset;
    return [Object.assign({ k: 0 }, list.dataset), JSON.stringify(list.dataset), rest];
  })()`,
  "handed back to the page":
    "[division.appendChild(input) === input, division.firstChild === input, input.parentNode === division]",
};

const PROGRAM = `
  const join = (...parts) => parts.join("");
  const read = (object, key) => object[key];
  const write = (object, key, value) => { object[key] = value; };
  const input = document.createElement("input");
  const division = document.createElement("div");
  const list = document.createElement("ul");
  division.id = "d";
  division.value;
  list.dataset.one = "1";
  list.dataset.two = "2";
  const circular = {};
  circular.self = circular;
  const cases = [${Object.values(CASES)
    .map((code) => `() => ${code}`)
    .join(",\n")}];
  export function answer(index) { return JSON.stringify(cases[index]()); }
`;

/** What JavaScript answers on the same kind of page. */
function inJavaScript(): (index: number) => string {
  const { window } = new JSDOM("<main><section></section></main>");
  const names = ["window", "document", "HTMLInputElement"] as const;
  const make = new Function(...names, `${PROGRAM.replace("export ", "")}\nreturn answer;`);
  return make(...names.map((name) => window[name]));
}

describe.each(["standalone", "linear"] as const)("#9553 names known at run time on %s", (target) => {
  let answer: (index: number) => string;
  let expected: (index: number) => string;
  beforeAll(async () => {
    expected = inJavaScript();
    answer = run(await build(PROGRAM, target, { fileName: "a.js" })).api.answer! as typeof answer;
  }, 120_000);

  it.each(Object.keys(CASES).map((name, index) => [name, index] as const))("%s", (_, index) => {
    expect(answer(index)).toBe(expected(index));
  });
});

it("#9553 stores texts under names known at run time, and reads and deletes them", async () => {
  const { localStorage } = new JSDOM("", { url: "https://example.test" }).window;
  const source = `export function f(prefix) {
    for (let index = 0; index < 3; index++) localStorage[prefix + index] = "v" + index;
    localStorage[7] = "seven";
    delete localStorage[prefix + 1];
    return [Object.keys(localStorage).sort().join(), localStorage[prefix + 2], prefix + 1 in localStorage].join(" ");
  }`;
  const { api } = run(await build(source, "standalone", { fileName: "a.js" }), { localStorage });
  expect(api.f!("k")).toBe("7,k0,k2 v2 false");
  expect({ ...localStorage }).toEqual({ 7: "seven", k0: "v0", k2: "v2" });
}, 120_000);

it("#9553 keeps a program in its element, and gives it the realm's part of the window", async () => {
  const source = `export function f(name, value) {
    try { window[name] = value; } catch (error) { return error.message; }
    return [window[name] === value, "localStorage" in window, window.Math.max(1, 2), "Math" in window].join();
  }
  export const outer = (name) => { try { document.body[name] = ""; } catch (error) { return error.message; } };`;
  const { api, window } = run(await build(source, "standalone", { fileName: "a.js" }));
  expect(api.f!("mine", 1)).toBe("true,false,2,true");
  expect("mine" in window).toBe(false);
  expect(api.f!("scrollX", 1)).toMatch(/may not change what is outside its element/);
  expect(api.outer!("outerHTML")).toMatch(/may not change what is outside its element/);
}, 120_000);

describe("#9553 which programs may ask for names that they do not write out", () => {
  const asks = (source: string, fileName: string): boolean => {
    const { checker, sourceFile } = analyzeSource(`${source}\nexport {};`, fileName, { allowJs: true });
    const needsNames = runTimeNames(checker, [sourceFile], (name) => name === "id" || name === "title");
    const visit = (node: ts.Node): boolean => needsNames(node) || ts.forEachChild(node, visit) === true;
    return visit(sourceFile);
  };

  it.each([
    ["a.ts", "const f = (k: string) => (document.body as Record<string, any>)[k];"],
    ["a.ts", "const f = (o: { id: string; title: string }, k: 'id' | 'title') => o[k];"],
    ["a.js", "const f = (o, k) => o[k];"],
    ["a.js", "const has = 'value' in document.createElement('input');"],
    ["a.js", "const { [key()]: value } = document.body; function key() { return 'id'; }"],
    ["a.js", "for (let i = 0; i < 3; i++) localStorage[i] = 'v';"],
    ["a.js", "const copy = Object.assign({}, document.body.dataset);"],
    ["a.js", "const text = JSON.stringify(localStorage);"],
    ["a.js", "const f = (k) => Object.prototype.hasOwnProperty.call(document.body.dataset, k);"],
    ["a.js", "delete document.body.dataset.a;"],
  ])("%s: %s", (fileName, source) => expect(asks(source, fileName)).toBe(true));

  it.each([
    ["a.ts", "const f = (values: string[], at: number) => values[at];"],
    ["a.ts", "interface State { a: number; b: number } const f = (s: State, k: keyof State) => s[k];"],
    ["a.ts", "const f = (counts: Record<string, number>, k: string) => counts[k];"],
    ["a.js", "const known = { a: 1 }; const f = (k) => known[k];"],
    ["a.js", "const f = (state) => { delete state.a; return { ...state, id: document.body.id }; };"],
    ["a.js", "const f = (list) => { for (let i = 0; i < list.length; i++) document.body.title = list[i]; };"],
  ])("not %s: %s", (fileName, source) => expect(asks(source, fileName)).toBe(false));
});
