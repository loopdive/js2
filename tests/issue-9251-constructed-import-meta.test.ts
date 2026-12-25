// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9251) A constructed `import.meta` on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { parseUserSource } from "../src/checker/parse-user-source.js";
import { ts } from "../src/ts-api.js";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";

const parse = (text: string) => {
  const file = parseUserSource("m.mjs", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return { file, errors: (file as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics!.length };
};

describe("#9251 a constructed import.meta", () => {
  it("is no constructor itself, but may hold one", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `var out = "";
        const kind = (run) => { try { run(); return "none"; } catch (error) { return error.name; } };
        out += kind(() => new import.meta()) + kind(() => new import.meta);
        import.meta.C = class { constructor(a) { this.a = a; } };
        out += new import.meta.C(4).a + "," + new import.meta["C"](5).a + "," + new import . meta.C(6).a;
        function made() { return new import.meta.C("new import.meta()").a; }
        out += made() + made;`,
    });
  });

  it("keeps the source's text and places", () => {
    const text = `export {};\nconst text = "new import.meta()";\nnew import.meta.C(1);`;
    const { file, errors } = parse(text);
    expect(errors).toBe(0);
    expect(file.text).toBe(text);
    const made = (file.statements[2] as ts.ExpressionStatement).expression as ts.NewExpression;
    expect(made.getText()).toBe("new import.meta.C(1)");
    expect((made.expression as ts.PropertyAccessExpression).expression.getText()).toBe("import.meta");
  });

  it("makes its file a Module, as any import.meta does", () => {
    expect(ts.isExternalModule(parse(`new import.meta();`).file)).toBe(true);
  });

  it("leaves the error where the import is a call", () => {
    expect(parse(`export {}; new import("./m.js");`).errors).toBeGreaterThan(0);
  });
});
