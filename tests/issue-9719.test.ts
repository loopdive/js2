// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9719) A program finds the getter and the setter of a page's property, as React does for the inputs that it controls.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { run } from "./helpers/web-page.js";

const PROGRAM = `
const input = document.createElement("input");
document.body.appendChild(input);
const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;

/** @returns {string} */
export function set() { setValue.call(input, "typed"); return input.value; }

/** Follows the value as React's trackValueOnNode does.
 * @returns {string} */
export function follow() {
  const { get, set } = Object.getOwnPropertyDescriptor(input.constructor.prototype, "value");
  let current = "";
  Object.defineProperty(input, "value", {
    configurable: true,
    get() { return get.call(this); },
    set(value) { current = "" + value; set.call(this, value); },
  });
  input.value = "a";
  setValue.call(input, "b");
  const answer = current + input.value;
  delete input.value;
  return answer + input.value;
}
`;

it.each(["standalone", "linear"] as const)(
  "#9719 describes a property of a page's class on %s",
  async (target) => {
    const result = await compile(PROGRAM, { fileName: "main.js", allowJs: true, ir: true, target });
    expect(result.errors).toEqual([]);
    const { api, root } = run(result);
    expect(api.set!()).toBe("typed");
    expect(root.querySelector("input")!.value).toBe("typed");
    expect(api.follow!()).toBe("abb");
  },
  120_000,
);
