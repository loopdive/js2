// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9315) `import "ses"`: how a program gets `lockdown` and `harden`, and what is refused. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { compile, compileMulti, compileProject, type CompileOptions, type CompileResult } from "../src/index.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const MINUTES = 180_000;

beforeEach(yieldToRpc);

const errorsOf = ({ errors }: CompileResult): string[] =>
  errors.filter(({ severity }) => severity === "error").map(({ message }) => message);

function output(result: CompileResult): string[] {
  expect(errorsOf(result)).toEqual([]);
  return printedBy(result.binary).trimEnd().split("\n");
}

const run = async (source: string, options: CompileOptions = {}): Promise<string[]> =>
  output(await compile(source, { ir: true, target: "standalone", fileName: "main.js", allowJs: true, ...options }));

/** Lines that print what `calls` answer or throw. */
const lines = (...calls: string[]): string =>
  calls
    .map(
      (call) =>
        `try { console.log(String(${call})); } catch (error) { console.log(error.name + ": " + error.message); }`,
    )
    .join("\n");

describe("#9315 what js2 does not have is an error", () => {
  it(
    "for options and functions, when the program reaches them",
    async () => {
      const printed = await run(
        `import "ses";\n${lines(
          "lockdown({ unheardOf: 1 })",
          'lockdown({ errorTrapping: "abort" })',
          'lockdown({ localeTaming: "no" })',
          "new Compartment()",
          "assert(true)",
          "typeof harden",
          'lockdown({ localeTaming: "unsafe", regExpTaming: "unsafe", dateTaming: "safe" })',
          "typeof /a/.compile",
          "harden(globalThis)",
        )}`,
      );
      expect(printed).toEqual([
        'Error: lockdown(): non supported option ["unheardOf"]',
        'Error: lockdown(): js2 does not support errorTrapping "abort"',
        'Error: lockdown(): "no" is no value of localeTaming',
        "Error: js2 does not support Compartment of the package ses, only lockdown and harden",
        "Error: js2 does not support assert of the package ses, only lockdown and harden",
        "undefined",
        "undefined",
        "function",
        "TypeError: js2 does not support harden of the global object",
      ]);
    },
    MINUTES,
  );

  it(
    "for code that is compiled at run time, unless the program accepts it",
    async () => {
      const calls = ["lockdown()", 'lockdown({ evalTaming: "no-eval" })', 'lockdown({ evalTaming: "unsafe-eval" })'];
      const refusal = (taming: string) =>
        `Error: lockdown(): js2 does not support evalTaming "${taming}" in a program that uses eval or Function, only "unsafe-eval"`;
      expect(await run(`import "ses";\nconst make = () => new Function("return 1");\n${lines(...calls)}`)).toEqual([
        refusal("safe-eval"),
        refusal("no-eval"),
        "undefined",
      ]);
    },
    MINUTES,
  );

  it("for other modules of the package, and beside the option that freezes earlier", async () => {
    const other = await compile('import "ses/compartment";', { ir: true });
    expect(errorsOf(other)).toEqual([
      "js2 has the modules ses and ses/lockdown of the package ses, not ses/compartment.",
    ]);
    for (const call of ['import("ses")', 'require("ses")']) {
      const called = await compile(`${call};`, { ir: true, fileName: "main.js", allowJs: true });
      expect(errorsOf(called)).toEqual([
        'js2 has ses only by the statement import "ses", not by import() or require().',
      ]);
    }
    const both = await compile('import "ses"; lockdown();', { freezeBuiltIns: true });
    expect(errorsOf(both)).toEqual([expect.stringContaining("'freezeBuiltIns' leaves nothing for lockdown()")]);
  });
});

it(
  "#9177 a request that names no path takes lockdown and harden for globals the program has",
  async () => {
    vi.stubEnv("JS2WASM_DEFAULT_PATH", "");
    try {
      const source = 'import "ses";\nlockdown();\nconsole.log(String(Object.isFrozen(harden({}))));';
      expect(await run(source, { ir: undefined })).toEqual(["true"]);
    } finally {
      vi.unstubAllEnvs();
    }
  },
  MINUTES,
);

describe("#9315 what a program does before lockdown", () => {
  it(
    "cannot turn harden off or keep a property",
    async () => {
      const printed = await run(`import "ses";
        Object.defineProperty(Array.prototype, 0, { configurable: false, set(value) {}, get() {} });
        ${lines("lockdown()")}`);
      expect(printed).toEqual(["TypeError: lockdown(): cannot remove Array.prototype.0, which is not a built-in"]);
    },
    MINUTES,
  );

  it(
    "to console.error runs after all is frozen",
    async () => {
      const source = `import "ses";
        Object.prototype.extra = 1;
        Object.defineProperty(Object.prototype, "evalTaming", { set(value) {}, get() { return "?"; }, configurable: true });
        console.error = () => { Array.prototype.late = 1; };
        ${lines("lockdown({ evalTaming: 'safeEval' })", "typeof [].late", "typeof harden", "lockdown()")}`;
      expect(await run(source)).toEqual([
        "undefined",
        "undefined",
        "function",
        "TypeError: Already locked down (SES_ALREADY_LOCKED_DOWN)",
      ]);
    },
    MINUTES,
  );

  it(
    "does not include the names that only the library has",
    async () => {
      const source = `import "ses"; ${lines("_\\u005fjs2b_mark_hardened({})", "_\\u005fjs2b_built_ins()")}`;
      expect(await run(source)).toEqual([
        "ReferenceError: __js2b_mark_hardened is not defined",
        "ReferenceError: __js2b_built_ins is not defined",
      ]);
    },
    MINUTES,
  );
});

describe("#9315 programs", () => {
  it(
    "without the import have none of it",
    async () => {
      expect(await run(lines("typeof lockdown", "typeof harden"))).toEqual(["undefined", "undefined"]);
    },
    MINUTES,
  );

  it(
    "say what lockdown removes",
    async () => {
      const source = `import "ses"; Array.prototype.last = 1; Math[Symbol("mine")] = 1; lockdown();`;
      expect(await run(source)).toEqual([
        "lockdown: removed Array.prototype.last, which is not a built-in",
        "lockdown: removed Math.Symbol(mine), which is not a built-in",
      ]);
    },
    MINUTES,
  );

  it(
    "of several modules share it, also in TypeScript",
    async () => {
      const result = await compileMulti(
        {
          "main.ts": `import "ses"; import { safe } from "./safe.js";
            lockdown({ errorTaming: "unsafe", legacyRegeneratorRuntimeTaming: "safe", dateTaming: "unsafe",
              mathTaming: "unsafe", __hardenTaming__: "safe" });
            const o = safe({ a: { b: 1 } });
            console.log(String(Object.isFrozen(o.a)), String(o.a.b));`,
          "safe.ts": `import "ses/lockdown"; export const safe = <T extends object>(value: T): T => harden(value);`,
        },
        "main.ts",
        { ir: true, target: "standalone" },
      );
      expect(output(result)).toEqual(["true 1"]);
    },
    MINUTES,
  );

  it(
    "on disk get js2's own, also where the package is installed",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "js2-ses-"));
      try {
        const installed = join(directory, "node_modules", "ses");
        mkdirSync(installed, { recursive: true });
        writeFileSync(join(installed, "package.json"), '{ "name": "ses", "main": "index.js" }');
        writeFileSync(join(installed, "index.js"), 'throw new Error("the installed one");');
        const entry = join(directory, "main.js");
        writeFileSync(entry, 'import "ses"; lockdown(); console.log(String(Object.isFrozen(harden({}))));');
        expect(output(await compileProject(entry, { ir: true, target: "standalone" }))).toEqual(["true"]);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    MINUTES,
  );
});
