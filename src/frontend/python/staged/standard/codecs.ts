// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The _codecs registry. CPython's encodings package supplies alias resolution and the codec classes. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { findAttribute } from "../attributes.js";
import { MemoryView, snapshot } from "../buffers.js";
import { bind, type Call } from "../builtins.js";
import { raise } from "../errors.js";
import { type Evaluator, positional } from "../evaluator.js";
import { isKnownTrue } from "../operators.js";
import { type Signature, takes } from "../signatures.js";
import { Cells, ListObject, ModuleObject, NONE, str, tuple, type Tuple, type Value } from "../values.js";
import { WIDE_CODECS } from "./wide-codecs.js";
import { CODEC_PRIMITIVES, codecErrorMessage } from "./codec-primitives.js";

function known(value: Value, at: Node): string {
  if (value.kind !== "str") return refuse("a codec name must be a known string", at);
  if (value.value.includes("\0")) return raise("ValueError", "embedded null character", at);
  return value.value;
}

function contents(entry: Value): Tuple | undefined {
  return entry.kind === "tuple" ? entry : entry.kind === "instance" ? entry.tupleValue : undefined;
}

function handler(name: string): Value {
  return { kind: "builtin", name, call: (_, at) => refuse(`calling '${name}' directly is not supported`, at) };
}

const ERRORS =
  "strict ignore replace xmlcharrefreplace backslashreplace namereplace surrogateescape surrogatepass".split(" ");

/** Some modules bind these on a class without calling them. A call must refuse, even inside a try. */
const OTHER = ["utf_7_encode", "utf_7_decode", "register_error"];

export function codecModule(run: Evaluator): ModuleObject {
  const functions = new ListObject([]);
  const cache = new Cells();
  const errors = new Cells(
    ERRORS.map((name) => [name, handler(name.startsWith("surrogate") ? name : name + "_errors")]),
  );
  function lookup(encoding: Value, at: Node): Tuple {
    const name = known(encoding, at);
    const key = name
      .replace(/[^a-zA-Z0-9.]+/g, "_")
      .replace(/^_|_$/g, "")
      .toLowerCase();
    const found = cache.get(key);
    if (found?.kind === "tuple") return found;
    run.importModule("encodings", at);
    for (const search of functions.known!) {
      const entry = run.call(search, positional(str(key)), at);
      if (entry.kind === "none") continue;
      if (contents(entry)?.items.length !== 4)
        return raise("TypeError", "codec search functions must return 4-tuples", at);
      const match = tuple([entry, search]);
      run.heap.set(cache, key, match);
      return match;
    }
    return raise("LookupError", `unknown encoding: ${name}`, at);
  }
  function convert(index: 0 | 1, textOnly = false): Signature<Call> {
    return takes(
      [1, 3],
      (run, [input, given, mode], at, keywords) => {
        if ((given && keywords.has("encoding")) || (mode && keywords.has("errors")))
          return refuse("duplicate codec argument", at);
        const encoding = given ?? keywords.get("encoding") ?? str("utf-8");
        const errors = mode ?? keywords.get("errors");
        if (errors) known(errors, at);
        const { items } = lookup(encoding, at);
        const entry = items[0]!;
        if (textOnly && entry.kind === "instance") {
          const text = findAttribute(run, entry, "_is_text_encoding", at);
          if (text && !isKnownTrue(run, text, at)) {
            const method = index === 0 ? "encode" : "decode";
            return raise(
              "LookupError",
              `'${known(encoding, at)}' is not a text encoding; use codecs.${method}() to handle arbitrary codecs`,
              at,
            );
          }
        }
        const fn = contents(entry)!.items[index]!;
        // bytes.decode passes a memoryview to custom Python decoders. codecs.decode passes its input unchanged.
        const custom =
          textOnly &&
          index === 1 &&
          fn.kind !== "builtin" &&
          items[1] !== run.importModule("encodings", at).cells.get("search_function");
        const data =
          custom && (input?.kind === "bytes" || input?.kind === "bytearray")
            ? new MemoryView(snapshot(input, at), 0, input.value.length, 1, true, NONE)
            : input!;
        const result = run.call(fn, errors ? positional(data, errors) : positional(data), at);
        const pair = contents(result);
        if (pair?.items.length !== 2)
          return raise(
            "TypeError",
            (index === 0 ? "encoder" : "decoder") + " must return a tuple (object, integer)",
            at,
          );
        return pair.items[0]!;
      },
      "encoding",
      "errors",
    );
  }
  const cells = new Cells(
    bind(() => run, {
      ...CODEC_PRIMITIVES,
      ...WIDE_CODECS,
      _error_message: takes(5, (_, [encoding, input, start, end, reason], at) => {
        if (
          (encoding?.kind !== "str" && !(encoding?.kind === "none" && input?.kind === "str")) ||
          (input?.kind !== "bytes" && input?.kind !== "str") ||
          start?.kind !== "int" ||
          end?.kind !== "int" ||
          reason?.kind !== "str"
        )
          return refuse("unsupported Unicode error fields", at);
        return str(
          codecErrorMessage(
            encoding.kind === "none" ? undefined : encoding.value,
            input,
            start.value,
            end.value,
            reason.value,
          ),
        );
      }),
      register: takes(1, (run, [fn], at) => {
        if (!isKnownTrue(run, run.call(run.builtins.get("callable")!, positional(fn!), at), at))
          return raise("TypeError", "argument must be callable", at);
        run.importModule("encodings", at);
        run.heap.change(functions, (all) => all.push(fn!));
        return NONE;
      }),
      unregister: takes(1, (run, [fn]) => {
        const i = functions.known!.indexOf(fn!);
        if (i >= 0) {
          run.heap.change(functions, (all) => all.splice(i, 1));
          for (const key of [...cache.keys()]) run.heap.delete(cache, key);
        }
        return NONE;
      }),
      lookup: takes(1, (_, [encoding], at) => lookup(encoding!, at).items[0]!),
      lookup_error: takes(1, (_, [error], at) => {
        const name = known(error!, at);
        return errors.get(name) ?? raise("LookupError", `unknown error handler name '${name}'`, at);
      }),
      _text_encode: convert(0, true),
      _text_decode: convert(1, true),
      encode: convert(0),
      decode: convert(1),
    }),
  );
  for (const name of OTHER) cells.set(name, handler(name));
  return new ModuleObject("_codecs", cells, "library");
}
