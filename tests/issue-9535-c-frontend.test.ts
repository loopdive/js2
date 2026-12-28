// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9535) C programs on the shared IR. The expected texts are clang's: `clang -fwrapv -ffp-contract=off <name>.c -lm`
 * in `tests/fixtures/c/`.
 */
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WASI } from "node:wasi";
import { afterAll, describe, expect, it } from "vitest";
import { compileC } from "../src/compiler/c-program.js";
import { MACHINE_BINARY } from "../src/ir/core/machine-operators.js";
import { foldMachineBinary } from "../src/ir/analysis/fold-machine-operators.js";
import { buildExecutable } from "../src/native/build-executable.js";

const directory = mkdtempSync(join(tmpdir(), "c-frontend-"));
afterAll(() => rmSync(directory, { recursive: true }));

const read = (name: string): string => readFileSync(new URL(`fixtures/c/${name}`, import.meta.url), "utf8");
const compile = (text: string): Uint8Array => compileC({ name: "main.c", text });

async function run(binary: Uint8Array): Promise<{ status: number; output: string }> {
  const path = join(directory, "output.txt");
  const [stdout, stderr] = [openSync(path, "w"), openSync(join(directory, "errors.txt"), "w")];
  try {
    const wasi = new WASI({ version: "preview1", args: ["main"], preopens: { ".": directory }, stdout, stderr });
    const imports = { wasi_snapshot_preview1: wasi.wasiImport };
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, imports);
    const status = wasi.start(instance) as unknown as number;
    return { status, output: readFileSync(path, "utf8") };
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
}
const outputOf = async (text: string): Promise<string> => (await run(compile(text))).output;

const PROGRAMS = { numbers: 4, language: 3, files: 0, print: 0, loops: 0, rules: 0, exits: 0 };
const hasClang = spawnSync("clang", ["--version"]).status === 0;

describe.each(Object.entries(PROGRAMS))("#9535 %s.c", (name, status) => {
  it("prints what clang's program prints", async () => {
    expect(await run(compile(read(`${name}.c`)))).toEqual({ status, output: read(`${name}.txt`) });
  });

  it.skipIf(!hasClang)("does so as a native program", () => {
    const program = join(directory, name);
    buildExecutable(compile(read(`${name}.c`)), program);
    const result = spawnSync(program, { cwd: directory, encoding: "utf8" });
    expect({ status: result.status, output: result.stdout }).toEqual({ status, output: read(`${name}.txt`) });
  });
});

describe("#10240 forward exits", () => {
  it("resumes at the label after an unconditional jump", async () => {
    expect((await run(compile("int main(){ goto done; return 3; done: return 7; }"))).status).toBe(7);
  });
  it.each([
    ["a: goto a;", /backward goto/],
    ["goto end; {end: return 0;}", /label end/],
    ["goto end; int x = 1; end: return x;", /across a declaration/],
    ["end: ; end: return 0;", /duplicate label/],
  ])("refuses unsupported control flow in %s", (body, reason) => {
    expect(() => compile("int main(){" + body + "}")).toThrow(reason);
  });
});

describe("#10240 compiler selection", () => {
  const script = fileURLToPath(new URL("../scripts/run-c.mts", import.meta.url));
  const file = fileURLToPath(new URL("fixtures/c/exits.c", import.meta.url));
  const cli = (args: string[], sdk = "") =>
    spawnSync(process.execPath, ["--import", "tsx", script, file, ...args], {
      encoding: "utf8",
      env: { ...process.env, WASI_SDK_PATH: sdk },
    });
  it("does not silently fall back to js2", () => {
    expect(cli(["--compiler", "unknown"]).status).toBe(2);
    expect(cli(["--compiler", "clang"]).stderr).toContain("WASI_SDK_PATH");
  });
  it.skipIf(!hasClang)("compiles native C directly with no WASI SDK", () => {
    const program = join(directory, process.platform === "win32" ? "clang exits.exe" : "clang exits");
    const result = cli(["--compiler", "clang", "--native", program]);
    expect(result.status, result.stderr).toBe(0);
    expect(spawnSync(program, [], { encoding: "utf8" }).stdout).toBe(read("exits.txt"));
  });
  it.skipIf(!process.env.WASI_SDK_PATH)("runs a Clang command on WASI", () => {
    const result = cli(["--compiler", "clang"], process.env.WASI_SDK_PATH);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(read("exits.txt"));
  });
});

describe("#9535 the C frontend", () => {
  it.each([
    ["int main() { goto missing; return 0; }", /main\.c:1:14: .*goto/],
    ["int main() {\n  return missing;\n}", /main\.c:2:10: .*missing/],
    ["int f(int x) { return x; }\nint main() { int (*g)(int) = f; return g(1); }", /main\.c:2:/],
    ["struct s { int a : 3; };\nint main() { return 0; }", /main\.c:1:/],
    ["int main() { switch (1ll) { default: return 0; } }", /main\.c:1:.*64 bits/],
    ['#include "missing.h"\nint main() { return 0; }', /main\.c:1:.*missing\.h/],
  ])("refuses what it cannot translate, with the place: %s", (source, message) => {
    expect(() => compile(source)).toThrow(message);
  });

  it("does not run a division early that the program does not reach", async () => {
    const source = `#include <stdio.h>
      static int f(int n, int d) { int s = 0; for (int i = 0; i < n; i++) if (d) s += 7 / d; return s; }
      int main(int count, char **list) { printf("%d %d", f(3, count - 1), f(3, count)); return 0; }`;
    expect(await outputOf(source)).toBe("0 21");
  });
});

/** Each operator on constants, which the compiler folds, and on variables, which the machine calculates. */
describe("#9535 operators of numbers with a width", () => {
  const TYPES = { int: "%d", unsigned: "%u", "long long": "%lld", "unsigned long long": "%llu", float: "%.9g" };
  const VALUES = ["0", "1", "-1", "7", "100", "2147483647", "4294967295", "-9223372036854775807ll"];
  const COMMON = ["+", "-", "*", "<", "<=", ">", ">=", "==", "!="];

  it.each(Object.entries(TYPES))("folds %s as the machine calculates", async (type, form) => {
    const isFloat = type === "float";
    const operators = isFloat ? [...COMMON, "/"] : [...COMMON, "/", "%", "&", "|", "^", "<<", ">>"];
    const shown = (operator: string) => (/[<>=]=?$|!=/.test(operator) && !/<<|>>/.test(operator) ? "%d" : form);
    const line = (operator: string, a: string, b: string) => `printf("${shown(operator)} ", ${a} ${operator} ${b});`;
    const constants: string[] = [];
    const variables: string[] = [];
    VALUES.forEach((left, i) =>
      VALUES.forEach((right, j) => {
        for (const operator of operators) {
          if (/^[/%]$/.test(operator) && /^(0|-1)$/.test(right)) continue;
          // It is -1 as an int, and the quotient of that and the smallest int is too large.
          if (/^[/%]$/.test(operator) && type === "int" && right === "4294967295") continue;
          if (/<<|>>/.test(operator) && !/^[017]$/.test(right)) continue;
          constants.push(line(operator, `(${type})${left}`, `(${type})${right}`));
          variables.push(line(operator, `v[${i}]`, `v[${j}]`));
        }
      }),
    );
    const program = (body: string[]) =>
      `#include <stdio.h>\n${type} v[] = {${VALUES}};\nint main() { ${body.join("\n")} return 0; }`;
    const calculated = await outputOf(program(variables));
    expect(calculated.split(" ").length).toBeGreaterThan(500);
    expect(await outputOf(program(constants))).toBe(calculated);
  });

  it.each(["float", "double"])(
    "preserves the sign of zero in %s initializers and runtime expressions",
    async (type) => {
      const suffix = type === "float" ? "f" : "";
      const zero = `0.0${suffix}`,
        one = `1.0${suffix}`;
      const source = `
      #include <string.h>
      static ${type} folded[] = { -${zero}, -${zero} * ${one}, ${one} * -${zero},
                                 +${zero}, +${zero} * ${one}, ${one} * +${zero} };
      static int signs(${type} *p) {
        int mask = 0;
        for (int i = 0; i < 6; i++) mask |= (((unsigned char *)&p[i])[sizeof(${type})-1] >> 7) << i;
        return mask;
      }
      int main(int count, char **args) {
        ${type} x = count, z = count - 1;
        ${type} runtime[] = { -z, -z * x, x * -z, z, z * x, x * z };
        return signs(folded) + 64 * (memcmp(folded, runtime, sizeof(folded)) != 0);
      }`;
      // clang: only the first three values of each array have their sign bit set.
      expect((await run(compile(source))).status).toBe(7);
    },
  );

  it("uses C's comparison to zero for NaN in constant conditions", async () => {
    const source = `
      #define N (0.0 / 0.0)
      static _Bool a = N;
      static int b = N ? 2 : 0, c = !N;
      static int d = N && 1, e = 1 && N, f = N || 0, g = 0 || N;
      int main(void) { return a + b + 4*c + 8*d + 16*e + 32*f + 64*g; }`;
    expect((await run(compile(source))).status).toBe(123);
  });

  it("folds no division that traps", () => {
    const zero = { i32: { kind: "i32", value: 0 }, i64: { kind: "i64", value: 0n } } as const;
    for (const [op, { operands, ...rest }] of Object.entries(MACHINE_BINARY))
      if ("mayTrap" in rest)
        expect(
          foldMachineBinary(op as keyof typeof MACHINE_BINARY, zero[operands as "i32"], zero[operands as "i32"]),
        ).toBeNull();
    const smallest = { kind: "i64", value: -(2n ** 63n) } as const;
    expect(foldMachineBinary("i64.div_s", smallest, { kind: "i64", value: -1n })).toBeNull();
  });
});
