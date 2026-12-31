// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10693) The value of a `define` stands for code, not for its name in a text or a comment.
import { expect, it } from "vitest";
import { applyDefineSubstitutionsWithMap } from "../src/compiler/define-substitution.js";

const NAME = "process.env.NODE_ENV";
const defined = (text: string, file = "a.js"): string =>
  applyDefineSubstitutionsWithMap(
    text,
    { [NAME]: '"test"', "typeof window": '"undefined"', DEV: "false" },
    undefined,
    file,
  ).source;

it.each([
  ["a text", `new P({ "${NAME}": 1 }, 'Set ${NAME}', "typeof window");`],
  ["a template", `t(\`${NAME} DEV\`);`],
  ["a regular expression", `/a ${NAME}/.test(x);`],
  ["comments", `f(/* ${NAME} */); // DEV`],
  ["the text of an element", `v = <p>DEV is off</p>;`, "a.jsx"],
])("leaves the name in %s", (_name, text, file) => {
  expect(defined(text, file)).toBe(text);
});

it.each([
  [`if (${NAME} === "test") f();`, `if ("test" === "test") f();`],
  [`f(\`a \${${NAME}}\`, typeof  window);`, `f(\`a \${"test"}\`, "undefined");`],
  [`const a = "DEV" + (DEV ? 1 : 2);`, `const a = "DEV" + (false ? 1 : 2);`],
  [`v = <p title={DEV}>DEV</p>;`, `v = <p title={false}>DEV</p>;`, "a.jsx"],
  [`DEV`, `false`],
])("gives the value in %s", (text, value, file) => {
  expect(defined(text, file)).toBe(value);
});
