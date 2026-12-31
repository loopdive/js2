// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { keptBuild, useBuildStore } from "../src/ir-option/build-store.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { HELPERS_SECTION } from "../src/shared/contracts/loop-helpers-abi.js";
import { MODULE_HEADER, withCustomSection } from "../src/emit/wasm-sections.js";
import { FLATTEN_OMITTED } from "../src/shared/contracts/optimizer-warning.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { withFakeWasmOpt } from "./helpers/fake-wasm-opt.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  useBuildStore(undefined);
  setPreparedValidation(checking);
});

const text = "export function f(x: number) { return x + 1; }";
const copy = 'fs.copyFileSync(args[0], args[args.indexOf("-o") + 1]);';
const retry = `if (args.includes("--skip-pass=flatten")) {
  ${copy}
} else {
  process.stderr.write("Fatal: Unsupported instruction for Flatten: BrOn");
  process.exit(1);
}`;

it("keeps a successful O4 retry with its exact warning, and declines combined failures", async () => {
  const result = await withFakeWasmOpt(retry, () => compile(text, { optimize: 4 }));
  expect(result.success).toBe(true);
  expect(result.errors).toContainEqual(
    expect.objectContaining({ code: "optimizer-warning", message: FLATTEN_OMITTED.brOn }),
  );
  const request = { program: { files: { "f.ts": text }, entry: "f.ts" }, options: { optimize: 4 as const } };
  const write = vi.fn();
  useBuildStore({ read: () => undefined, write });
  for (const message of Object.values(FLATTEN_OMITTED)) {
    const errors = result.errors.map((error) => ({ ...error, message }));
    const good = { ...result, errors };
    await keptBuild(request, async () => good);
    expect(write).toHaveBeenCalledWith(request, good);
    write.mockClear();
    const interrupted = { ...result, errors: errors.map((e) => ({ ...e, message: message + "\nfailed next round" })) };
    await keptBuild(request, async () => interrupted);
    await keptBuild(request, async () => ({ ...good, linear: interrupted }));
    await keptBuild(request, async () => ({ ...good, success: false }));
    expect(write).not.toHaveBeenCalled();
  }
});

it("does not lose an incomplete main round behind a successful retry for a helper", async () => {
  const empty = Uint8Array.from(MODULE_HEADER);
  const input = withCustomSection(empty, HELPERS_SECTION, empty);
  const script = `if (fs.readFileSync(args[0]).length === 8) {
    ${retry}
  } else if (fs.existsSync(__filename + ".used")) {
    process.stderr.write("declined second round");
    process.exit(1);
  } else {
    fs.writeFileSync(__filename + ".used", "");
    fs.writeFileSync(args[args.indexOf("-o") + 1], Buffer.concat([fs.readFileSync(args[0]), Buffer.from([0,2,1,120])]));
  }`;
  const result = await withFakeWasmOpt(script, () => optimizeBinaryAsync(input, { level: 4, passes: 2 }));
  expect(result.warning).toContain("declined second round");
  expect(result.warning).toContain(FLATTEN_OMITTED.brOn);
});
