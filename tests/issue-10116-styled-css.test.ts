// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import {
  buildNpmCompatPerfDriver,
  getNpmCompatPerfSpec,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
} from "./dogfood/npm-compat-perf-specs.mjs";

const spec = getNpmCompatPerfSpec("styled-components");

it("uses the tagged result, including interpolated text, in the native operation", () => {
  expect(spec.workloadId).toBe("styled-css-v1");
  const calls: string[] = [];
  const css = (template: TemplateStringsArray, value: string) => {
    calls.push(template[0] + value + template[1]);
    return ["xyz", "!", value];
  };
  expect(spec.nativeOperation({ css }, "red")).toBe(7);
  expect(calls).toEqual(["& { red }"]);
  expect(() => spec.nativeOperation({ css: undefined }, "red")).toThrow(TypeError);
});

it.each(["standalone-static", "standalone-dynamic"] as const)("executes the tag at every iteration in %s", (lane) => {
  const moduleSource = `export function css(template,value) {
    if(template[0]!=="& { " || template[1]!==" }") throw new Error("unexpected template");
    globalThis.inputs.push(value);
    return ["prefix:",value, "END"];
  }`;
  const driver = buildNpmCompatPerfDriver(spec, "data:text/javascript," + encodeURIComponent(moduleSource), lane);
  const stdout = execFileSync(process.execPath, ["--input-type=module"], {
    encoding: "utf8",
    input:
      driver +
      `
    globalThis.inputs=[];
    const result=${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(15,314);
    console.log(JSON.stringify({result, inputs:globalThis.inputs}));
  `,
  });
  const inputs = Array.from({ length: 15 }, (_, index) =>
    lane === "standalone-static" ? spec.staticInput : spec.dynamicInput(spec.staticInput, 314, index),
  );
  expect(JSON.parse(stdout)).toEqual({
    inputs,
    result: inputs.reduce((total: number, s: string) => total + 10 + s.length, 0),
  });
});
