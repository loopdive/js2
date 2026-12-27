// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9951) A deleted member stays absent even while the host page retains its own descriptor.
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { compileApart } from "./helpers/child-compile.js";
import { run } from "./helpers/web-page.js";

const source = `
export function keyboard(name) {
  const prior = new KeyboardEvent("keypress", { charCode: 85 });
  const prototype = KeyboardEvent.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "charCode");
  const results = [name in prior, prior.charCode, "charCode" in prototype, delete prototype.charCode];
  const later = new KeyboardEvent("keypress", { charCode: 81 });
  results.push(name in prior, prior.charCode, "charCode" in prototype, name in later, later[name]);
  prior[name] = 67;
  results.push(name in prior, prior.charCode, Object.hasOwn(prior, name), name in later);
  Object.defineProperty(prototype, "charCode", descriptor);
  return results.concat(name in later, later.charCode, prior[name]).join();
}
export function otherClass(name) {
  const input = document.createElement("input");
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  input.value = "original";
  delete HTMLInputElement.prototype[name];
  const textarea = document.createElement("textarea");
  textarea.value = "other";
  const results = [name in input, typeof input[name], name in textarea, textarea.value];
  Object.defineProperty(HTMLInputElement.prototype, name, descriptor);
  return results.concat(input.value).join();
}
export function hiddenValue() {
  const input = document.querySelector("input");
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  delete HTMLInputElement.prototype.value;
  const results = [input.value, "value" in input, Object.hasOwn(input, "value"), Object.keys(input).includes("value")];
  input.value = "changed";
  Object.defineProperty(HTMLInputElement.prototype, "value", descriptor);
  return results.concat(input.value).join();
}
export function ownMethod() {
  const div = document.getElementById("d");
  const results = [Object.hasOwn(div, "remove"), div.remove(), div.isConnected];
  Element.prototype.remove.call(div);
  return results.concat(div.isConnected).join();
}
export function inspectAccessor() {
  const input = document.getElementById("accessor");
  const prototype = HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  delete prototype.value;
  const own = Object.getOwnPropertyDescriptor(input, "value");
  const results = [Object.hasOwn(input, "value"), "value" in input, Object.keys(input).includes("value"),
    own.enumerable, typeof own.get, typeof own.set];
  Object.defineProperty(prototype, "value", descriptor);
  return results.join();
}
export function callAccessor() {
  const input = document.getElementById("accessor");
  const own = Object.getOwnPropertyDescriptor(input, "value");
  own.set.call(input, "set");
  try { own.get.call(input); } catch (error) { return error.message; }
}
export function ownNonMethod() {
  const div = document.getElementById("hidden");
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "remove");
  const before = div.remove;
  delete Element.prototype.remove;
  const results = [before, div.remove, "remove" in div, Object.hasOwn(div, "remove"), Object.keys(div).includes("remove")];
  Object.defineProperty(Element.prototype, "remove", descriptor);
  return results.concat(div.remove, div.isConnected).join();
}
export function parentMethod() {
  const select = document.querySelector("select");
  const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "remove");
  const different = select.remove !== Element.prototype.remove;
  delete HTMLSelectElement.prototype.remove;
  const inherited = select.remove === Element.prototype.remove;
  select.remove(0);
  const results = [different, inherited, select.isConnected, select.length];
  Object.defineProperty(HTMLSelectElement.prototype, "remove", descriptor);
  document.body.appendChild(select);
  select.remove(0);
  results.push(select.isConnected, select.length);
  const div = document.body.appendChild(document.createElement("div"));
  try { descriptor.value.call(div, 0); } catch (error) { results.push(error.name); }
  return results.concat(div.isConnected).join();
}
`;

it.each(["standalone", "linear"] as const)(
  "respects deletion and restoration on %s",
  { timeout: 240_000 },
  async (target) => {
    const page = new JSDOM(
      '<input><select><option>1</option></select><div id="d"></div><div id="hidden"></div><input id="accessor">',
    );
    page.window.document.getElementById("d")!.remove = () => "overridden";
    Object.defineProperty(page.window.document.getElementById("hidden")!, "remove", { value: "hidden" });
    let reads = 0;
    let written = "";
    Object.defineProperty(page.window.document.getElementById("accessor")!, "value", {
      get() {
        reads++;
        throw new TypeError("getter ran");
      },
      set(value: string) {
        written = value;
      },
    });
    const input = page.window.document.querySelector("input")!;
    Object.defineProperty(input, "value", { value: "own", writable: true });
    const result = await compileApart(source, { ir: true, target, allowJs: true, fileName: "page.js" });
    expect(result.errors).toEqual([]);
    const { api, window } = run(result, {}, page);
    const original = Object.getOwnPropertyDescriptor(window.KeyboardEvent.prototype, "charCode");
    expect(api.keyboard!("charCode")).toBe("true,85,true,true,false,,false,false,,true,67,true,false,true,81,67");
    expect(api.otherClass!("value")).toBe("false,undefined,true,other,original");
    expect(Object.getOwnPropertyDescriptor(window.KeyboardEvent.prototype, "charCode")).toEqual(original);
    expect(api.parentMethod!()).toBe("true,true,false,1,true,0,TypeError,true");
    expect(api.hiddenValue!()).toBe("own,true,true,false,changed");
    expect(input.value).toBe("changed");
    expect(api.ownMethod!()).toBe("true,overridden,true,false");
    expect(api.ownNonMethod!()).toBe("hidden,hidden,true,true,false,hidden,true");
    expect(api.inspectAccessor!()).toBe("true,true,false,false,function,function");
    expect(reads).toBe(0);
    expect(written).toBe("");
    expect(api.callAccessor!()).toBe("getter ran");
    expect(reads).toBe(1);
    expect(written).toBe("set");
  },
);

// Keep this program separate. An unrelated computed read would mask a missing proxy.
const indirect = `
export function erased() {
  const erase = Reflect.deleteProperty;
  const input = document.createElement("input");
  input.value = "live";
  const before = input.value;
  const prototype = HTMLInputElement.prototype;
  const ok = erase(prototype, "value");
  return [before, ok, typeof input.value].join();
}`;

it.each(["standalone", "linear"] as const)(
  "keeps prototype deletion through an alias on %s",
  { timeout: 240_000 },
  async (target) => {
    const result = await compileApart(indirect, { ir: true, target, allowJs: true, fileName: "page.js" });
    expect(result.errors).toEqual([]);
    const { api } = run(result, {}, new JSDOM(""));
    expect(api.erased!()).toBe("live,true,undefined");
  },
);
