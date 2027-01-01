// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The texts that the writer of plain data (`json-plain-bodies.ts`) makes, against those of Node. */
import { expect } from "vitest";
import { instantiatePreparedArtifact } from "../../src/test262/test262-prepared-runtime.js";
import { compileDeferredModule, freshRealmOut } from "./prepared-node-agreement.js";

/** `put(f)` adds the text of what `f` makes to `out`, or the name of what it throws. */
export const JSON_PUT = `
  var out = "";
  function put(f) { var t; try { t = JSON.stringify(f()); } catch (e) { t = e.name; } out += t + ";"; }
`;

/** Compiles `source` once, with `writer` among its functions, and compares its string `out` with that in Node. */
export async function writesAsNode(source: string, backend: "wasmgc" | "linear", writer: string): Promise<void> {
  const exported = `${source}
export function size(): number { return out.length; }
export function unit(i: number) { return out.charCodeAt(i); }`;
  const target = backend === "linear" ? "linear" : "standalone";
  const compiled = await compileDeferredModule(exported, { target, backend, emitWat: true });
  expect(compiled.wat).toContain(writer);
  const { __module_init, size, unit } = instantiatePreparedArtifact(compiled).instance.exports as Record<
    string,
    (i?: number) => number
  >;
  __module_init!();
  const out = Array.from({ length: size!() }, (_, i) => String.fromCharCode(unit!(i))).join("");
  expect(out.split(";")).toEqual(freshRealmOut(source).split(";"));
}
