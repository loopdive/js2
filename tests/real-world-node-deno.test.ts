import { expect, it } from "vitest";
import { compileApart } from "./helpers/child-compile.js";
import { compileReal, compileValid } from "./real-world-helpers.js";

/**
 * Real-world server-runtime APIs: Node.js and Deno.
 *
 * Neither runtime's API surface is part of the ECMAScript spec, so test262 never covers `process`, `Buffer`, `node:*`
 * builtins, or the `Deno.*` namespace. Node's modules and globals are compiled along. Deno's are not supported: a program
 * that reads them is refused by name, and `ir: true` compiles a program without the global.
 */
it("compiles node:path imports", { timeout: 300_000 }, async () => {
  const { success, errors, binary } = await compileApart(
    `
    import { join, basename, extname } from "node:path";
    export function describe(p: string): string {
      return join(basename(p), extname(p));
    }
    `,
    { prefer: "quick-build" },
  );
  expect(success, JSON.stringify(errors)).toBe(true);
  expect(WebAssembly.validate(binary as BufferSource)).toBe(true);
});

const GLOBAL_USES = [
  {
    use: "process.stdout.write",
    source: `
    declare const process: { stdout: { write(s: string): void } };
    export function log(line: string): void {
      process.stdout.write(line);
    }
    `,
  },
  {
    use: "Buffer.from(...).length",
    source: `
    export function byteLength(s: string): number {
      return Buffer.from(s, "utf8").length;
    }
    `,
  },
  {
    use: "Deno.cwd()",
    source: `
    declare const Deno: { cwd(): string };
    export function pwd(): string {
      return Deno.cwd();
    }
    `,
  },
  {
    use: "Deno.env.get()",
    source: `
    declare const Deno: { env: { get(key: string): string | undefined } };
    export function home(): string | undefined {
      return Deno.env.get("HOME");
    }
    `,
  },
  {
    use: "Deno.readTextFile() with await",
    source: `
    declare const Deno: { readTextFile(p: string): Promise<string> };
    export async function size(p: string): Promise<number> {
      const text = await Deno.readTextFile(p);
      return text.length;
    }
    `,
  },
  {
    use: "Deno.serve()",
    source: `
    declare const Deno: { serve(handler: (req: any) => any): void };
    export function start(): void {
      Deno.serve((req: any) => "ok");
    }
    `,
  },
];

it.each(GLOBAL_USES)("a program that uses $use compiles with `ir: true`", async ({ source }) => {
  await compileValid(source, { ir: true });
});

it.each(GLOBAL_USES.filter(({ use }) => use.startsWith("Deno.")))(
  "a program that uses $use is refused by name",
  async ({ source }) => {
    const { success, errors } = await compileReal(source);
    expect(success).toBe(false);
    expect(errors.map(({ message }) => message).join("\n")).toContain("js2 does not support 'Deno' yet");
  },
);
