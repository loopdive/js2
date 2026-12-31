// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { bothAnswers } from "./helpers/both-answers.js";
import { scriptLines } from "./helpers/script-lines.js";
import { SLOPPY_SCRIPT_GOAL, staticEarlyError } from "../src/frontend/eval/early-errors.js";

function parsedEval(source: string): ts.SourceFile {
  return ts.createSourceFile("<eval>.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
}

describe("#3632 folded eval Script early errors", () => {
  it("throws a catchable SyntaxError where the text would run", async () => {
    const { js2, node } = await bothAnswers(
      `
        export function test(): number {
          let caught = 0;
          try { eval("'use strict'; var public = 1;"); } catch (e) {
            if (!(e instanceof SyntaxError)) return -1;
            caught++;
          }
          try { eval("var eval;"); } catch (e) {
            if (!(e instanceof SyntaxError)) return -2;
            caught++;
          }
          try { eval("'use strict'; arguments = 1;"); } catch (e) {
            if (!(e instanceof SyntaxError)) return -3;
            caught++;
          }
          try { eval("'use strict'; function f(a, a) {}"); } catch (e) {
            if (!(e instanceof SyntaxError)) return -4;
            caught++;
          }
          try { eval("'use strict'; var octal = 010;"); } catch (e) {
            if (!(e instanceof SyntaxError)) return -5;
            caught++;
          }
          OUTER: while (true) {
            try { eval("break OUTER;"); } catch (e) {
              if (!(e instanceof SyntaxError)) return -6;
              caught++;
            }
            try { eval("continue OUTER;"); } catch (e) {
              if (!(e instanceof SyntaxError)) return -7;
              caught++;
            }
            break;
          }
          return caught;
        }
      `,
      "test",
    );
    expect(js2).toBe(7);
    expect(js2).toEqual(node);
  });

  it("keeps sloppy names and targets of the text itself valid", async () => {
    const lines = await scriptLines(`
      LOG(eval("var public = 1; 3"));
      LOG((0, eval)("implements: { break implements; } 4"));
      LOG(eval("while (true) { break; } 5"));
      LOG(eval("LOCAL: { break LOCAL; } 6"));
    `);
    expect(lines).toEqual(["3", "4", "5", "6"]);
  });

  it("keeps property names legal while rejecting orphan control statements", () => {
    expect(
      staticEarlyError(parsedEval(`"use strict"; ({ public: 1 }).public;`), { ...SLOPPY_SCRIPT_GOAL, strict: true }),
    ).toBeUndefined();
    expect(staticEarlyError(parsedEval(`LOCAL: while (true) { continue LOCAL; }`), SLOPPY_SCRIPT_GOAL)).toBeUndefined();
    expect(staticEarlyError(parsedEval(`break CALLER;`), SLOPPY_SCRIPT_GOAL)).toMatch(/Undefined break target/);
    expect(staticEarlyError(parsedEval(`continue CALLER;`), SLOPPY_SCRIPT_GOAL)).toMatch(/Undefined continue target/);
  });
});
