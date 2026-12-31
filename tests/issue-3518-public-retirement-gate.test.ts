import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { decodePreparedIrProgram, encodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";

function prepare(source: string, both = true) {
  const ast = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
  return prepareWholeIrProgram({
    sourceFiles: ast.sourceFiles,
    entrySource: ast.entryFile,
    checker: ast.checker,
    policy: { backend: "wasmgc", target: "host" },
    runtimePolicies: both
      ? [
          { backend: "wasmgc", target: "host" },
          { backend: "linear", target: "host" },
        ]
      : [{ backend: "wasmgc", target: "host" }],
    deferTopLevelInit: false,
  });
}

describe("recovered A/C dependency controls — never public-route credit", () => {
  it("real codec rejects removing a runtime provider and replaying a donor projection", () => {
    const source = prepare("export async function run(x: number): Promise<number> { return await (x + 1); }", false);
    const donor = prepare("export function calculate(x: number): number { return x + 91; }");
    expect(source.kind).toBe("prepared");
    expect(donor.kind).toBe("prepared");
    if (source.kind !== "prepared" || donor.kind !== "prepared") throw new Error("dependency preparation failed");
    const removed = JSON.parse(encodePreparedIrProgram(source.program));
    const providers = removed.program.runtime[0].prepared.manifest.providers;
    expect(providers.length).toBeGreaterThan(0);
    providers.pop();
    const sortJson = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(sortJson).join(",")}]`;
      if (value && typeof value === "object")
        return `{${Object.keys(value)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${sortJson((value as Record<string, unknown>)[k])}`)
          .join(",")}}`;
      return JSON.stringify(value);
    };
    expect(() => decodePreparedIrProgram(sortJson(removed))).toThrow(/provider|runtime|projection|manifest/);
    const replaced = JSON.parse(encodePreparedIrProgram(source.program));
    replaced.program.runtime = JSON.parse(encodePreparedIrProgram(donor.program)).program.runtime;
    expect(() => decodePreparedIrProgram(sortJson(replaced))).toThrow(/runtime|projection|unit|function|body/);
  });
});
