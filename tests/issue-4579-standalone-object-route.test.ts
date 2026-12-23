import { describe, expect, it } from "vitest";
import { compile, compileToObject } from "../src/index.js";

describe("#4579 standalone physical route audit", () => {
  it("emits the relocatable object from the target-aware executable pipeline (#8082)", async () => {
    const source = `declare function tick(): void; export function main(): number { tick(); return 1; }`;
    const object = compileToObject(source, { target: "standalone" });
    const executable = await compile(source, { target: "standalone", optimize: false });

    expect(object.success).toBe(true);
    expect(executable.success).toBe(true);
    const objectModule = new WebAssembly.Module(object.object);
    const executableModule = new WebAssembly.Module(executable.binary);
    expect(WebAssembly.Module.imports(objectModule)).toEqual(WebAssembly.Module.imports(executableModule));
    expect(WebAssembly.Module.exports(objectModule)).toEqual(WebAssembly.Module.exports(executableModule));
    expect(WebAssembly.Module.customSections(objectModule, "linking")).toHaveLength(1);
  });
});
