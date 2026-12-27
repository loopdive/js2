import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const run = async (source: string, fileName: string) =>
  (await js2Exports(source, { fileName, skipSemanticDiagnostics: true })).run!();

describe("#3793 retained function-object parser wrappers", () => {
  it("three wrappers of Acorn keep the Parser as `this`", async () => {
    const answer = await run(
      `
      var Parser = function Parser(value) {
        this.value = value;
      };
      Parser.prototype.read = function read() {
        return this.value;
      };
      Parser.parse = function parse(value) {
        return new this(value).read();
      };
      Parser.parseExpressionAt = function parseExpressionAt(value, position, options) {
        return new this(value + position + options).read();
      };
      Parser.tokenizer = function tokenizer(value, options) {
        return new this(value + options).read();
      };

      function parse(value) {
        return Parser.parse(value);
      }
      function parseExpressionAt(value, position, options) {
        return Parser.parseExpressionAt(value, position, options);
      }
      function tokenizer(value, options) {
        return Parser.tokenizer(value, options);
      }

      export function run() {
        return parse(37) + parseExpressionAt(10, 2, 3) + tokenizer(40, 2);
      }
      `,
      "issue-3793-retained-parser-wrappers.mjs",
    );
    expect(answer).toBe(94);
  });

  it("aliases, receiver writes, duplicate method writes, and computed calls", async () => {
    const answer = await run(
      `
      var Stable = function Stable(value) { this.value = value; };
      Stable.parse = function parse(value) { return value; };
      var Alias = Stable;

      var Reassigned = function Reassigned(value) { this.value = value; };
      Reassigned.parse = function parse(value) { return value; };
      Reassigned = Stable;

      var Duplicate = function Duplicate(value) { this.value = value; };
      Duplicate.parse = function parse(value) { return value; };
      Duplicate.parse = function parseAgain(value) { return value + 1; };

      function aliasWrapper(value) {
        return Alias.parse(value);
      }
      function reassignedWrapper(value) {
        return Reassigned.parse(value);
      }
      function duplicateWrapper(value) {
        return Duplicate.parse(value);
      }
      function computedWrapper(value) {
        return Stable["parse"](value);
      }

      export function run() {
        return aliasWrapper(1) + reassignedWrapper(2) + duplicateWrapper(3) + computedWrapper(4);
      }
      `,
      "issue-3793-retained-parser-wrapper-fallbacks.mjs",
    );
    expect(answer).toBe(11);
  });

  it("a wrapper with a string result", async () => {
    const answer = await run(
      `
      var Factory = function Factory() {};
      Factory.method = function method(value: string): string {
        return value;
      };

      function wrapper(value: string): string {
        return Factory.method(value);
      }

      export function run() {
        return wrapper("abc").length;
      }
      `,
      "issue-3793-retained-parser-wrapper-string-result.ts",
    );
    expect(answer).toBe(3);
  });

  it("a wrapper with a boolean argument", async () => {
    const answer = await run(
      `
      var Factory = function Factory() {};
      Factory.method = function method(value: boolean): any {
        return value ? 7 : 3;
      };

      function wrapper(value: boolean): any {
        return Factory.method(value);
      }

      export function run(): number {
        return wrapper(true);
      }
      `,
      "issue-3793-retained-parser-wrapper-boolean-argument.ts",
    );
    expect(answer).toBe(7);
  });
});
