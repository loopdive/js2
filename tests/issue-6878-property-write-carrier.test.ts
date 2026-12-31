// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const controls = [
  [
    "any receiver preserves a Boolean primitive write",
    `var obj: any = { p: 17 }; var holder: any = { result: 0 };
     holder.result = delete obj.p;
     if (holder.result !== true || typeof holder.result !== "boolean") return 11;
     if (+holder.result !== 1 || holder.result * 4 !== 4) return 12;`,
  ],
  [
    "unannotated receiver preserves a Boolean primitive write",
    `var holder = { result: 0 };
     holder.result = true;
     if (holder.result !== true || typeof holder.result !== "boolean") return 21;
     if (+holder.result !== 1 || holder.result * 4 !== 4) return 22;`,
  ],
  [
    "same-spelled property on a separate literal stays numeric",
    `var holder: any = { result: 0 }; var numeric = { result: 17 };
     holder.result = true; numeric.result = 23;
     if (holder.result !== true || typeof holder.result !== "boolean") return 31;
     if (numeric.result !== 23 || typeof numeric.result !== "number") return 32;`,
  ],
  [
    "number-only writes retain Number identity",
    `var holder = { result: 0 };
     holder.result = 17; holder.result = holder.result + 6;
     if (holder.result !== 23 || typeof holder.result !== "number") return 41;`,
  ],
  [
    "literal computed key preserves a Boolean primitive write",
    `var holder: any = { result: 0 };
     holder["result"] = true;
     if (holder.result !== true || typeof holder.result !== "boolean") return 51;`,
  ],
  [
    "wrapped receiver and literal property name preserve Boolean identity",
    `var holder: any = ({ ["result"]: 0 });
     (holder as any).result = true;
     if (holder.result !== true || typeof holder.result !== "boolean") return 61;`,
  ],
] as const;

describe.each(["host", "standalone"] as const)("#6878 primitive property carrier (%s)", (target) => {
  it.each(controls)("%s", async (_name, body) => {
    const result = await compile(
      `function test(): number { ${body} return 1; }
       var actual = test();
       if (actual !== 1) throw new Error("Property carrier: " + actual);`,
      {
        fileName: "issue-6878-property-write-carrier.ts",
        skipSemanticDiagnostics: true,
        deferTopLevelInit: true,
        ...(target === "standalone" ? { target: "standalone" as const } : {}),
      },
    );
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    expect(result.binary.length).toBeGreaterThan(0);
    const binary = new Uint8Array(result.binary);
    expect(WebAssembly.validate(binary)).toBe(true);
    const imports = result.importObject ?? {};
    const { instance } = await WebAssembly.instantiate(binary, imports);
    const bind = (imports as { __setInstance?: (instance: WebAssembly.Instance) => void }).__setInstance;
    if (target === "host") expect(typeof bind).toBe("function");
    bind?.(instance);
    expect(typeof instance.exports.__module_init).toBe("function");
    (instance.exports.__module_init as () => void)();
  });
});
