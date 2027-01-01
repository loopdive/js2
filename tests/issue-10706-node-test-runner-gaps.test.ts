// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10706: what the runner of Node's own tests gave a program too little of. Nothing is compiled.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { COMPUTED_SPECIFIER, NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { givenFiles } from "../scripts/node/tests/given-files.mts";
import { sourceFacts } from "../scripts/node/tests/source-facts.mts";

describe("#10706 the outputs of a program without a system", () => {
  function outputs() {
    const lines: string[] = [];
    const later: (() => void)[] = [];
    const process: any = { stdout: {}, stderr: {}, nextTick: (callback: () => void) => later.push(callback) };
    const requireBuiltin = Object.assign(() => ({ Buffer }), { library: { process } });
    const module = { exports: undefined as any };
    new Function("module", new NodeLibrary("/none").runtime("printed")!)(module);
    return { ...process, lines, later, flush: module.exports(requireBuiltin, (line: string) => lines.push(line)) };
  }

  it("print whole lines, and the rest at the end", () => {
    const { stdout, stderr, lines, flush } = outputs();
    expect(stdout.write("one ")).toBe(true);
    stderr.write("error");
    stdout.write(Buffer.from("two\nthree\nfo"));
    stdout.write("7572", "hex");
    expect(lines).toEqual(["one two\nthree"]);
    flush();
    flush();
    expect(lines).toEqual(["one two\nthree", "four", "error"]);
  });

  it("refuse what Node's refuse", () => {
    const { stdout } = outputs();
    expect(() => stdout.write("a", "none")).toThrow("Unknown encoding: none");
    expect(() => stdout.write([65])).toThrow(TypeError);
  });

  it("call back later, with an encoding or without one", () => {
    const { stdout, later } = outputs();
    const heard: string[] = [];
    stdout.write("a", () => heard.push("a"));
    stdout.write("b", "utf8", () => heard.push("b"));
    stdout.write("c", "utf8");
    expect(heard).toEqual([]);
    for (const callback of later) callback();
    expect(heard).toEqual(["a", "b"]);
  });
});

describe("#10706 the files that a test finds", () => {
  const checkout = mkdtempSync(join(tmpdir(), "js2-given-files-"));
  afterAll(() => rmSync(checkout, { recursive: true }));
  mkdirSync(join(checkout, "test/fixtures/keys"), { recursive: true });
  for (const name of ["a.pem", "b.pem", "c.pem"]) writeFileSync(join(checkout, "test/fixtures/keys", name), name);
  const given = (source: string) => {
    const file = join(checkout, "test.js");
    writeFileSync(file, source);
    return Object.keys(givenFiles([file], checkout)).map((path) => path.split("/").at(-1));
  };

  it("are the keys that it names in the call", () => {
    expect(given(`fixtures.readKey('a.pem', 'utf8'); f('b.pem');`)).toEqual(["test.js", "a.pem"]);
  });
  it("are all keys where it computes the name", () => {
    const all = ["test.js", "a.pem", "b.pem", "c.pem"];
    expect(given("fixtures.readKey(`${name}.pem`)")).toEqual(all);
    expect(given("fixtures.readKey(cert + '-key.pem', 'ascii')")).toEqual(all);
  });
});

it("#10706 a script that a test loads from the fixtures is part of its program", () => {
  const code = `require(fixtures.path('a', 'b.js')); require(fixtures.path(name)); require(other.path('c.js'));`;
  const loaded = sourceFacts("main.cjs", code, "/checkout/test/fixtures").references.map(({ specifier }) => specifier);
  expect(loaded).toEqual(["/checkout/test/fixtures/a/b.js", COMPUTED_SPECIFIER, COMPUTED_SPECIFIER]);
});
