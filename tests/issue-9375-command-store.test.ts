// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openBuildStore } from "../src/cli-build-store.js";
import { commandStore } from "../src/cli-command-store.js";
import { compileMulti } from "../src/index.js";
import * as erasure from "../src/ir-option/javascript-program.js";
import { storeCommandGraph } from "../src/ir-option/watched-command.js";
import { watchedProgram, watchProgramGraph } from "../src/ir/prepared-program/watched-program.js";
import * as signatures from "../src/frontend/function-export-signature.js";
import * as proofs from "../src/ir/functions/proven-types.js";
import * as bodies from "../src/ir/prepared-program/numeric-bodies.js";
import { prepareIrProgramAbiEntries, sealSourceEntries } from "../src/ir/prepared-program/program-abi-contracts.js";
import { freezePreparedIrValue } from "../src/ir/program/data.js";
import * as producer from "../src/ir/prepared-program/program-source.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  watchProgramGraph(undefined);
  setPreparedValidation(checking);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const entry = "./entry.js";
const options = {
  target: "linear",
  environment: "wasi",
  laneWidth: "open",
  optimize: false,
  performanceReport: false,
  runtimeEvalProvider: false,
} as const;
const project = (n: string, m: string) => ({
  "./values.js": `let n=${n};export function add(x){return x+n;}`,
  "./function.js": `import {add} from "./values.js";export function f(x){return add(x)*${m};}`,
  [entry]: 'import {f} from "./function.js"; console.log(f(8));',
});

function storage() {
  let bytes: Buffer | undefined;
  const files = {
    read: () => bytes,
    write: vi.fn((_: string | Uint8Array, row: string | Uint8Array) => {
      bytes = Buffer.from(row as Uint8Array);
    }),
  };
  return {
    file: files,
    async build(input: ReturnType<typeof project>, key = 1) {
      const graph = Uint8Array.of(key);
      const finish = storeCommandGraph(graph, commandStore(files, graph));
      const prepare = vi.spyOn(erasure, "javaScriptProgram").mockClear();
      const infer = vi.spyOn(proofs, "provenTypes").mockClear();
      const lower = vi.spyOn(bodies, "lowerNumericBody").mockClear();
      const issue = vi.spyOn(producer, "prepareIrProgramSources").mockClear();
      const result = await compileMulti(input, entry, options);
      finish(result.success);
      expect(watchedProgram).toBeUndefined();
      const made = issue.mock.results.at(-1)?.value;
      return {
        result,
        checked: prepare.mock.calls.length,
        inferred: infer.mock.calls.length,
        lowered: lower.mock.calls.length,
        packet: made?.kind === "prepared" ? producer.captureTypedIrProgramInput(made) : undefined,
      };
    },
  };
}

it("reopens the lowering without retaining a checker and changes global and function literals independently", async () => {
  const { file, build } = storage();
  const first = await build(project("1", "1"));
  expect(first.result.success).toBe(true);
  expect(first.inferred).toBeGreaterThan(0);
  expect(first.lowered).toBeGreaterThan(0);
  expect(file.write).toHaveBeenCalledOnce();
  for (const input of [project("1234", "1"), project("1", "728"), project("9999", "321")]) {
    const edited = await build(input);
    expect(edited.checked).toBe(0);
    expect(edited.inferred).toBe(0);
    expect(edited.lowered).toBe(0);
    const fresh = await storage().build(input);
    expect(edited.result.success).toBe(true);
    expect(edited.result.binary).toEqual(fresh.result.binary);
    expect(edited.result.errors).toStrictEqual(fresh.result.errors);
    expect(edited.packet).toStrictEqual(fresh.packet);
  }
  expect(file.write).toHaveBeenCalledOnce();
});

it("reopens arithmetic instructions by occurrence only while grouping and tokenization agree", async () => {
  const input = (expr: string) => {
    const files = project("3", "4");
    files["./values.js"] = files["./values.js"].replace("x+n", expr);
    return files;
  };
  const { file, build } = storage();
  await build(input("x+12*n"));
  for (const expr of ["x-123/n", "x+1/n", "x-5*n"]) {
    const current = await build(input(expr));
    const fresh = await storage().build(input(expr));
    expect(current.checked).toBe(0);
    expect(current.inferred).toBe(0);
    expect(current.lowered).toBe(0);
    expect(current.packet).toStrictEqual(fresh.packet);
    expect(current.result.binary).toEqual(fresh.result.binary);
  }
  expect(file.write).toHaveBeenCalledOnce();
  const regrouped = await build(input("x*12+n"));
  expect(regrouped.checked).toBeGreaterThan(0);
  expect(regrouped.lowered).toBeGreaterThan(0);
  expect(regrouped.result.binary).toEqual((await compileMulti(input("x*12+n"), entry, options)).binary);
});

it("does not turn a comment into an arithmetic operand or publish a failed edit", async () => {
  const { file, build } = storage();
  const files = project("1", "3");
  files["./values.js"] = files["./values.js"].replace("x+n", "x+/*operand*/n");
  expect((await build(files)).result.success).toBe(true);
  const bad = { ...files, "./values.js": files["./values.js"].replace("x+", "x/") };
  const current = await build(bad);
  expect(current.result.success).toBe(false);
  expect(current.result.errors).toStrictEqual((await compileMulti(bad, entry, options)).errors);
  expect(file.write).toHaveBeenCalledOnce();
  const good = { ...files, "./values.js": files["./values.js"].replace("x+", "x-") };
  expect((await build(good)).lowered).toBe(0);

  // With the closing brace on another line this edit still parses but returns x alone.
  const multiline = { ...files, "./values.js": files["./values.js"].replace("n;}", "n;\n}") };
  expect((await build(multiline)).result.success).toBe(true);
  const shorter = { ...multiline, "./values.js": multiline["./values.js"].replace("x+", "x/") };
  const reparsed = await build(shorter);
  expect(reparsed.checked).toBeGreaterThan(0);
  expect(reparsed.result.success).toBe(true);
  expect(reparsed.result.binary).toEqual((await compileMulti(shorter, entry, options)).binary);
});

it("reuses proven presentation slots across width changes and rechecks other declarations", async () => {
  const { build, file } = storage();
  const inspect = vi.spyOn(signatures, "primitiveSignature");
  await build(project("1", "12"));
  expect(inspect).toHaveBeenCalled();
  const store = commandStore(file, Uint8Array.of(1));
  const saved = store.read()!;
  expect(saved.source.presentation).toBe(true);
  for (const files of [project("987654", "1"), project("2", "34567")]) {
    inspect.mockClear();
    const reused = await build(files);
    expect(inspect).not.toHaveBeenCalled();
    const fresh = await compileMulti(files, entry, options);
    expect(inspect).toHaveBeenCalled();
    expect(reused.result.success).toBe(true);
    expect(reused.result.binary).toEqual(fresh.binary);
    expect(reused.result.exportSignatures).toEqual(fresh.exportSignatures);
  }

  // A call proof by itself does not attest to the declaration slots.
  store.write({ ...saved, source: { ...saved.source, presentation: false } });
  inspect.mockClear();
  const ordinary = await build(project("3", "7"));
  expect(ordinary.inferred).toBe(0);
  expect(inspect).toHaveBeenCalled();
  store.write(saved);
  inspect.mockClear();
  const changed = project("3", "7");
  changed["./values.js"] = "let n=3;export function add(x){function nested(y){return y+n;}return nested(x);}";
  const edited = await build(changed);
  expect(inspect).toHaveBeenCalled();
  const fresh = await compileMulti(changed, entry, options);
  expect(edited.result.success).toBe(fresh.success);
  expect(edited.result.errors).toStrictEqual(fresh.errors);
  expect(edited.result.binary).toEqual(fresh.binary);
});

it("checks all files and does not replace a good snapshot on failure", async () => {
  const { file, build } = storage();
  await build(project("1", "2"));
  const broken = project("7", "");
  const bad = await build(broken);
  expect(bad.result.errors.length).toBeGreaterThan(0);
  expect(bad.result.success).toBe(false);
  expect(bad.result.errors).toStrictEqual((await compileMulti(broken, entry, options)).errors);
  expect((await build(project("8", "4"))).lowered).toBe(0);
  expect(file.write).toHaveBeenCalledOnce();
  for (const input of [project("1", "1+3"), project("1", "2"), project("0", "2"), project("9", "2")]) {
    const edited = await build(input);
    expect(edited.lowered).toBeGreaterThan(0);
    expect(edited.result.binary).toEqual((await compileMulti(input, entry, options)).binary);
  }
});

it("binds saved data to the resolved graph and ignores damaged or truncated records", async () => {
  const { file, build } = storage();
  await build(project("3", "4"));
  expect((await build(project("4", "5"), 2)).checked).toBeGreaterThan(0);
  const bytes = file.read()!;
  bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
  expect((await build(project("5", "6"), 2)).lowered).toBeGreaterThan(0);
  file.write("", bytes.subarray(0, 20));
  expect((await build(project("5", "7"), 2)).lowered).toBeGreaterThan(0);
  setPreparedValidation(true);
  expect((await build(project("6", "8"), 2)).checked).toBeGreaterThan(0);
});

it("rechecks a changed import binding before reusing a function body", async () => {
  const { build } = storage();
  await build(project("1", "2"));
  const input = {
    ...project("1", "2"),
    "./values.js": "export const n=1;",
    "./function.js": 'import {n} from "./values.js";export function f(x){return (x+n)*2;}',
  };
  const edited = await build(input);
  expect(edited.checked).toBeGreaterThan(0);
  expect(edited.inferred).toBeGreaterThan(0);
  expect(edited.result.success).toBe(true);
  expect(edited.result.binary).toEqual((await compileMulti(input, entry, options)).binary);
});

it("infers the signatures again when a number argument becomes a string", async () => {
  const { build } = storage();
  const files = project("12", "8");
  await build(files);
  const input = { ...files, [entry]: files[entry].replace("f(8)", 'f("8")') };
  const edited = await build(input);
  const fresh = await compileMulti(input, entry, options);
  expect(edited.inferred).toBeGreaterThan(0);
  expect(edited.result.success).toBe(fresh.success);
  expect(edited.result.errors).toStrictEqual(fresh.errors);
  expect(edited.result.binary).toEqual(fresh.binary);
});

it("seals decoded startup and global bindings while leaving bodies editable", async () => {
  const { file, build } = storage();
  await build(project("1", "2"));
  const store = commandStore(file, Uint8Array.of(1));
  const first = store.read()!;
  const plans = first.source.rest.startup;
  expect(plans.some((plan) => plan.bindings.length)).toBe(true);
  expect(Object.isFrozen(plans)).toBe(true);
  for (const plan of plans) {
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.bindings)).toBe(true);
    for (const binding of plan.bindings) expect(Object.isFrozen(binding)).toBe(true);
  }
  const { globals } = first.source.rest;
  expect(globals.some(({ binding }) => binding.tdzGlobalRef)).toBe(true);
  for (const { binding } of globals) {
    expect(Object.isFrozen(binding.type)).toBe(true);
    for (const ref of [binding.globalRef, binding.tdzGlobalRef]) {
      if (!ref) continue;
      expect(Object.isFrozen(ref)).toBe(true);
      expect(Object.isFrozen(ref.binding)).toBe(true);
    }
  }
  expect(Object.isFrozen(first.source.functions)).toBe(false);
  const next = store.read()!.source.rest.startup;
  expect(next).not.toBe(plans);
  expect(next).toStrictEqual(plans);
});

it("shares a global contract only when its reference and type are both immutable", async () => {
  const { build } = storage();
  await build(project("1", "2"));
  const { packet } = await build(project("3", "2"));
  const entries = prepareIrProgramAbiEntries(packet!);
  const entry = entries.find(({ contract }) => contract.kind === "global")!;
  const { contract } = entry;
  if (contract.kind !== "global") throw new Error("expected global storage");
  for (const borrowed of [{ ...contract.ref }, { ...contract.type }]) {
    const changed = "binding" in borrowed ? { ...contract, ref: borrowed } : { ...contract, type: borrowed };
    const copy = { ...entry, contract: changed };
    sealSourceEntries([copy]);
    expect(Object.isFrozen(borrowed)).toBe(false);
    expect(freezePreparedIrValue(copy)).not.toBe(copy);
  }
  sealSourceEntries([entry]);
  expect(freezePreparedIrValue(entry)).toBe(entry);
});

it("declines data serialization would flatten or omit without invoking getters", async () => {
  const { file, build } = storage();
  await build(project("1", "2"));
  const store = commandStore(file, Uint8Array.of(1));
  const saved = store.read()!;
  const get = vi.fn();
  const values = [
    new Set(),
    () => 1,
    NaN,
    { [Symbol()]: 1 },
    Object.defineProperty({}, "hidden", { value: 1 }),
    Object.defineProperty({}, "x", { get, enumerable: true }),
  ];
  for (const value of values) {
    const plan = { ...saved.plan, value };
    store.write({ ...saved, plan });
  }
  expect(file.write).toHaveBeenCalledOnce();
  expect(get).not.toHaveBeenCalled();
});

it("isolates on-disk command snapshots by graph, compiler and environment", async () => {
  const { file, build } = storage();
  await build(project("1", "2"));
  const key = Uint8Array.of(1);
  const saved = commandStore(file, key).read()!;
  const root = mkdtempSync(join(tmpdir(), "js2-commands-"));
  try {
    const cli = join(root, "cli.js");
    const other = join(root, "next.js");
    writeFileSync(cli, "one");
    writeFileSync(other, "two");
    const open = (commandLine = cli) => openBuildStore(join(root, "cache"), { usesLibraries: false, commandLine });
    open().command(key).write(saved);
    expect(open().command(key).read()).toStrictEqual(saved);
    expect(open().command(Uint8Array.of(2)).read()).toBeUndefined();
    expect(open(other).command(key).read()).toBeUndefined();
    vi.stubEnv("JS2WASM_COMMAND_STORE_TEST", "changed");
    expect(open().command(key).read()).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true });
  }
});
