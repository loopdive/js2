import { describe, expect, it } from "vitest";
import { compileReal, compileValid } from "./real-world-helpers.js";

/**
 * Real-world server-runtime APIs: Node.js and Deno.
 *
 * Neither runtime's API surface is part of the ECMAScript spec, so test262 never covers `process`, `Buffer`, `node:*`
 * builtins, or the `Deno.*` namespace. Node's modules are compiled along. The runtimes' globals are not supported: a
 * program that reads one is refused by name, and `ir: true` compiles it without the global.
 */
it("compiles node:path imports", async () => {
  await compileValid(`
    import { join, basename, extname } from "node:path";
    export function describe(p: string): string {
      return join(basename(p), extname(p));
    }
  `);
});

const GLOBAL_USES = [
  {
    name: "process",
    use: "process.stdout.write",
    source: `
    declare const process: { stdout: { write(s: string): void } };
    export function log(line: string): void {
      process.stdout.write(line);
    }
    `,
  },
  {
    name: "Buffer",
    use: "Buffer.from(...).length",
    source: `
    export function byteLength(s: string): number {
      return Buffer.from(s, "utf8").length;
    }
    `,
  },
  {
    name: "Deno",
    use: "Deno.cwd()",
    source: `
    declare const Deno: { cwd(): string };
    export function pwd(): string {
      return Deno.cwd();
    }
    `,
  },
  {
    name: "Deno",
    use: "Deno.env.get()",
    source: `
    declare const Deno: { env: { get(key: string): string | undefined } };
    export function home(): string | undefined {
      return Deno.env.get("HOME");
    }
    `,
  },
  {
    name: "Deno",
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
    name: "Deno",
    use: "Deno.serve()",
    source: `
    declare const Deno: { serve(handler: (req: any) => any): void };
    export function start(): void {
      Deno.serve((req: any) => "ok");
    }
    `,
  },
];

describe.each(GLOBAL_USES)("a program that uses $use", ({ name, source }) => {
  it("is refused by name", async () => {
    const result = await compileReal(source);
    expect(result.success).toBe(false);
    expect(result.errors.map(({ message }) => message).join("\n")).toContain(`js2 does not support '${name}' yet`);
  });

  it("compiles with `ir: true`", async () => {
    await compileValid(source, { ir: true });
  });
});
