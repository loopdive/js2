// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parse } from "acorn";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function literal(text, kind, escapeText) {
  // Library selection can see names and calls in the raw source. Write one
  // escape per UTF-16 unit, including each half of a surrogate pair.
  if (escapeText) {
    const units = text.replace(/[\s\S]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
    return kind === "string" ? '"' + units + '"' : units;
  }
  return kind === "string" ? JSON.stringify(text) : text.replace(/\\|\x60|\$\{/g, "\\$&").replaceAll("\r", "\\r");
}

// Only replace complete text tokens. Never splice a sample into code or
// into an interpolation. Offsets refer to the unmodified, pinned bundle.
export function withSamples(source, texts, escapeText = false) {
  assert.equal(typeof escapeText, "boolean", "Expected a boolean escapeText");
  const pending = new Map(texts.map(({ start, value }) => [start, value]));
  assert(pending.size > 0 && pending.size === texts.length, "Expected distinct input positions");
  const samples = new Set(pending.values());
  let from = 0;
  let output = "";
  parse(source, {
    ecmaVersion: "latest",
    sourceType: "module",
    onToken({ type, start, end, value }) {
      if (!pending.has(start)) return;
      const sample = pending.get(start);
      assert(typeof value === "string" && (type.label === "string" || type.label === "template"), "Expected text");
      assert(!samples.has(value), "Training shares an input with the measured program");
      assert(typeof sample === "string" && sample.length === value.length, "Expected the same UTF-16 length");
      output += source.slice(from, start) + literal(sample, type.label, escapeText);
      from = end;
      pending.delete(start);
    },
  });
  assert.equal(pending.size, 0, "Input position is not a token boundary");
  return output + source.slice(from);
}

export function inputs(manifest) {
  const { program, training } = JSON.parse(readFileSync(manifest, "utf8"));
  function load({ file, sha256 }) {
    const bytes = readFileSync(resolve(dirname(manifest), file));
    assert.equal(hash("sha256", bytes), sha256, file);
    return utf8.decode(bytes);
  }
  assert.notEqual(program.answer, training.answer, "Training must have an observable effect");
  const bytes = load(program);
  const texts = training.texts.map((t) => ({ start: t.start, value: load(t) }));
  const variant = withSamples(bytes, texts, training.escapeText);
  const sha256 = hash("sha256", variant);
  if (training.sha256 !== undefined) assert.equal(sha256, training.sha256, "Training digest");
  return {
    original: { bytes, sha256: program.sha256, answer: program.answer },
    sample: { bytes: variant, sha256, answer: training.answer },
    changes: texts.length,
  };
}

export function checkAnswer(output, expected) {
  const results = output.split(/\r?\n/).filter((line) => line.startsWith("result "));
  assert(typeof expected === "string" && /^\d+ -?\d+$/.test(expected), "Expected length and checksum");
  const line = "result " + expected;
  assert.deepEqual(results, [line, line]);
}
