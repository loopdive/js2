// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { checkAnswer, inputs, withSamples } from "./inputs.mjs";

test("positions stay relative to the original source through quotes, newlines and non-BMP text", () => {
  const source = `/*😀*/ "1234" + 'ab'`;
  const texts = [
    { start: source.indexOf("'"), value: "😀" },
    { start: source.indexOf('"'), value: '"\n\\a' },
  ];
  assert.equal(runInNewContext(withSamples(source, texts)), '"\n\\a😀');
});

test("data cannot add an interpolation or end the template", () => {
  const sample = "${oops}`\\\r";
  const source = "`" + "x".repeat(sample.length) + "${42}end`";
  const replaced = withSamples(source, [
    { start: 1, value: sample },
    { start: source.indexOf("end"), value: "xyz" },
  ]);
  assert.equal(runInNewContext(replaced), sample + "42xyz");
});

test("escaped fixtures keep calls and names out of the source and preserve both text token kinds", () => {
  const value = 'data.table(promises)\x60${oops}"\\\r\n\0😀';
  const empty = "x".repeat(value.length);
  const source = "let number = 42; '" + empty + "' + \x60" + empty + "${number}!\x60";
  const texts = [
    { start: source.indexOf("'"), value },
    { start: source.indexOf("\x60") + 1, value },
  ];
  const encoded = withSamples(source, texts, true);
  assert.match(withSamples(source, texts), /\.table\(promises\)/);
  assert.doesNotMatch(encoded, /table|promises|oops/);
  assert.equal(runInNewContext(encoded), value + value + "42!");
  assert.throws(() => withSamples(source, texts, "false"), /boolean/);
  assert.throws(() => withSamples("'one'", [{ start: 0, value: "one" }], true), /shares an input/);
});

test("rejects unchanged input, different lengths, duplicate sites and edits outside text tokens", () => {
  const source = "let s = 'x'";
  const input = { start: 8, value: "y" };
  for (const plan of [
    [],
    [input, input],
    [{ ...input, value: "x" }],
    [{ ...input, value: "ab" }],
    ...[0, 4, 7, 9, 11, 12].map((start) => [{ ...input, start }]),
  ]) {
    assert.throws(() => withSamples(source, plan));
  }
});

test("rejects a held-out text used as a different training input", () => {
  const swapped = [
    { start: 1, value: "two" },
    { start: 7, value: "one" },
  ];
  assert.throws(() => withSamples("['one','two']", swapped), /shares an input/);
});

test("pins the original bundle and external fixture separately and reproduces the selected training input", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "js2-sample-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function put(file, text) {
    writeFileSync(join(dir, file), text);
    return { file, sha256: hash("sha256", text) };
  }
  const program = { ...put("data.js", "void 'one'"), answer: "1 98" };
  const row = { ...put("input.txt", "two"), start: 5 };
  const training = { answer: "1 97", texts: [row], sha256: hash("sha256", 'void "two"') };
  const same = put("same.json", JSON.stringify({ program, training: { ...training, answer: program.answer } }));
  assert.throws(() => inputs(join(dir, same.file)), /observable/);
  const file = join(dir, put("manifest.json", JSON.stringify({ program, training })).file);
  assert.equal(inputs(file).sample.bytes, 'void "two"');
  training.escapeText = true;
  put("manifest.json", JSON.stringify({ program, training }));
  assert.throws(() => inputs(file), /Training digest/);
  const escaped = 'void "\\u0074\\u0077\\u006f"';
  training.sha256 = hash("sha256", escaped);
  put("manifest.json", JSON.stringify({ program, training }));
  assert.equal(inputs(file).sample.bytes, escaped);
  assert.equal(inputs(file).original.bytes, "void 'one'");
  put("input.txt", "six");
  assert.throws(() => inputs(file), /input.txt/);
  put("input.txt", "two");
  put("data.js", "void 'ten'");
  assert.throws(() => inputs(file), /data.js/);
});

test("both results in each run must match the pinned answer", () => {
  assert.throws(() => checkAnswer("result 0\nresult 0\n", "0"), /length and checksum/);
  const ok = "result 5 -72\n";
  const bad = "result 5 -73\n";
  checkAnswer(ok + "times 1 2 3\n" + ok, "5 -72");
  for (const output of ["", ok, ok + bad, bad + ok, ok + ok + ok]) assert.throws(() => checkAnswer(output, "5 -72"));
});
