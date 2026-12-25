// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9176) The text of an error whose `name` or `message` is no string.
import { describe, it } from "vitest";
import { agreesWithNode, compileDeferredModule, runnerOptions } from "./helpers/prepared-node-agreement.js";

const thrown = (text: string) =>
  `var out; try { out = ${text}; } catch (error) { out = "" + (error instanceof TypeError); }`;
const written = (writes: string, text: string) => `var error = new Error("x"); ${writes} ${thrown(text)}`;

describe("#9176 Error.prototype.toString", () => {
  it.each([
    ["a number as message", written("error.message = 7;", "error.toString()")],
    ["an object as name, in a conversion", written('error.name = { toString() { return "Q"; } };', '"" + error')],
    ["both undefined", written("error.name = undefined; error.message = undefined;", "String(error)")],
    ["an empty name and a null message", thrown('Error.prototype.toString.call({ name: "", message: null })')],
    ["an object without either", thrown("Error.prototype.toString.call({})")],
    ["a Symbol as message", thrown("Error.prototype.toString.call({ message: Symbol() })")],
    ["a number in the text of `stack`", written("error.message = 7;", "error.stack.slice(0, 8)")],
    [
      "a Symbol name before the message",
      `var log = "";
       ${thrown(`Error.prototype.toString.call({
         name: Symbol(),
         get message() { log += "message"; },
       })`)}
       out += log;`,
    ],
    [
      "each part read and converted in turn",
      `var log = "";
       var part = (key) => ({ toString() { log += key + " text;"; return key; } });
       var text = Error.prototype.toString.call({
         get message() { log += "message;"; return part("message"); },
         get name() { log += "name;"; return part("name"); },
       });
       var out = log + text;`,
    ],
  ])("%s", { timeout: 180_000 }, async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });

  it("a module of functions alone converts a caught value", { timeout: 180_000 }, async () => {
    await compileDeferredModule(
      "export function f(x: number): number { try { throw x * 2; } catch (e: any) { return e * 1; } }",
    );
  });
});
