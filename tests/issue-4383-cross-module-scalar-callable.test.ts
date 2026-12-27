import { describe, expect, it } from "vitest";
import { allAnswersOfProject } from "./helpers/both-answers.js";

/** A module whose default export is `code`'s function `name`, with a type that says nothing of its parameter. */
const behindAny = (name: string, code: string) => `${code}
/** @type {(value: any) => any} */
const exported = ${name};
export default exported;
`;

/** The function returns its parameter, which the comment gives the type `type`. */
const declaredAs = (type: string) =>
  behindAny(
    "same",
    `/**\n * @param {${type}} value\n * @returns {${type}}\n */\nfunction same(value) { return value; }`,
  );

const NORMALIZE = behindAny("normalize", "function normalize(value) { return value < 0 ? 0 : value; }");

const PROGRAMS: Record<string, readonly [source: string, files: Record<string, string>]> = {
  "a default that a function in between hands on": [
    `import normalize from "./normalize.js";
     export function test(): number { return normalize(3); }
     export function negative(): number { return normalize(-3); }
     export function omitted(): number { return (normalize as any)(); }`,
    {
      "./normalize.js": behindAny(
        "normalize",
        `function withDefault(value = 5) { return value; }
         function normalize(value) { if (value < 0) value = 0; return withDefault(value); }`,
      ),
    },
  ],
  "arguments of another type than the declared one": [
    `import booleanValue from "./booleanValue.js";
     import symbolValue from "./symbolValue.js";
     import bigintValue from "./bigintValue.js";
     export function testBoolean(): any { return booleanValue(1); }
     export function testSymbol(): any { return symbolValue(1); }
     export function testBigInt(): any { return bigintValue((1n << 100n) + 7n); }`,
    {
      "./booleanValue.js": declaredAs("boolean"),
      "./symbolValue.js": declaredAs("symbol"),
      "./bigintValue.js": declaredAs("bigint"),
    },
  ],
  "an argument of type any": [
    `import normalize from "./normalize.js";
     const value: any = 3;
     export function test(): any { return normalize(value); }`,
    { "./normalize.js": NORMALIZE },
  ],
  "a Boolean result": [
    `import predicate from "./predicate.js";
     export function test(): any { return typeof predicate(1) + predicate(-1); }`,
    { "./predicate.js": behindAny("predicate", "function predicate(value) { return value > 0; }") },
  ],
};

describe("#4383 a function of another module, called through a type that says nothing of it", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_title, [source, files]) => {
    const { js2, node } = await allAnswersOfProject(source, files, { allowJs: true, skipSemanticDiagnostics: true });
    expect(js2).toEqual(node);
  });
});
