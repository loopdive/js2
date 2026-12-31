// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Partition, trim and split bytes without applying Unicode whitespace rules. */
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { isKnownTrue } from "./operators.js";
import { MAX_SSIZE } from "./indices.js";
import { type Binary, binaryResult, byteWidth, byteMethod, contiguous, pinned } from "./byte-methods.js";
import { locate, occurrences } from "./byte-search.js";
import { ListObject, tuple, type Value } from "./values.js";

const SPACE = " \t\n\r\v\f";

function piece(self: Binary, data: string): Binary {
  return binaryResult(self, data, true);
}

function partition(right: boolean) {
  return byteMethod(right ? "rpartition" : "partition", 1, 1, (_, self, [value], at) => {
    const sep = contiguous(value!, at);
    if (!sep.length) return raise("ValueError", "empty separator", at);
    const text = self.value;
    const i = locate(text, sep, 0, text.length, right);
    if (i < 0) return tuple((right ? ["", "", text] : [text, "", ""]).map((s) => piece(self, s)));
    // bytes.partition retains the supplied separator object, even a view.
    return tuple([
      piece(self, text.slice(0, i)),
      self.kind === "bytes" ? value! : piece(self, sep),
      piece(self, text.slice(i + sep.length)),
    ]);
  });
}

function remove(right: boolean) {
  return byteMethod(right ? "removesuffix" : "removeprefix", 1, 1, (_, self, [value], at) => {
    const data = contiguous(value!, at),
      text = self.value;
    const match = right ? text.endsWith(data) : text.startsWith(data);
    return piece(self, !match ? text : right ? text.slice(0, text.length - data.length) : text.slice(data.length));
  });
}

function strip(name: "strip" | "lstrip" | "rstrip") {
  return byteMethod(name, 0, 1, (_, self, [chars], at) => {
    const set = !chars || chars.kind === "none" ? SPACE : contiguous(chars, at);
    const text = self.value;
    let first = 0,
      end = text.length;
    if (name !== "rstrip") while (first < end && set.includes(text[first]!)) first++;
    if (name !== "lstrip") while (end > first && set.includes(text[end - 1]!)) end--;
    return piece(self, text.slice(first, end));
  });
}

function size(run: Evaluator, v: Value | undefined, at: Node) {
  if (!v) return -1;
  return byteWidth(run, v, at);
}

function fields(text: string, sep: string | undefined, right: boolean, limit: number): string[] {
  const parts: string[] = [];
  let first = 0,
    end = text.length;
  for (;;) {
    if (sep === undefined) {
      while (first < end && SPACE.includes(text[right ? end - 1 : first]!)) {
        if (right) end--;
        else first++;
      }
      if (first === end) break;
    }
    if (parts.length === limit) break;
    if (right) {
      let i = end;
      if (sep === undefined) {
        while (i > first && !SPACE.includes(text[i - 1]!)) i--;
      } else {
        const match = locate(text, sep, first, end, true);
        if (match < 0) break;
        i = match + sep.length;
      }
      parts.push(text.slice(i, end));
      end = i - (sep?.length ?? 0);
    } else {
      let i = first;
      if (sep === undefined) {
        while (i < end && !SPACE.includes(text[i]!)) i++;
      } else {
        i = locate(text, sep, first, end);
        if (i < 0) break;
      }
      parts.push(text.slice(first, i));
      first = i + (sep?.length ?? 0);
    }
  }
  if (sep !== undefined || first < end) parts.push(text.slice(first, end));
  return right ? parts.reverse() : parts;
}

function split(right: boolean) {
  return byteMethod(
    right ? "rsplit" : "split",
    0,
    2,
    (run, self, args, at, kw) => {
      const value = args[0] ?? kw.get("sep");
      const limit = size(run, args[1] ?? kw.get("maxsplit"), at);
      const sep = !value || value.kind === "none" ? undefined : contiguous(value, at);
      if (sep === "") return raise("ValueError", "empty separator", at);
      return new ListObject(fields(self.value, sep, right, limit).map((s) => piece(self, s)));
    },
    "sep",
    "maxsplit",
  );
}

const lines = byteMethod(
  "splitlines",
  0,
  1,
  (run, self, [value], at, kw) => {
    const flag = value ?? kw.get("keepends");
    const keep = flag && isKnownTrue(run, flag, at);
    const text = self.value,
      parts: Value[] = [];
    let first = 0;
    for (const match of text.matchAll(/\r\n?|\n/g)) {
      const after = match.index + match[0].length;
      parts.push(piece(self, text.slice(first, keep ? after : match.index)));
      first = after;
    }
    if (first < text.length) parts.push(piece(self, text.slice(first)));
    return new ListObject(parts);
  },
  "keepends",
);

const replace = byteMethod("replace", 2, 3, (run, self, [from, to, count], at) => {
  let old = contiguous(from!, at),
    data = contiguous(to!, at);
  let limit = -1;
  if (count) {
    limit = pinned(from!, () => pinned(to!, () => size(run, count, at)));
    // __index__ can overwrite either exported buffer without resizing it.
    if (count.kind === "instance") {
      old = contiguous(from!, at);
      data = contiguous(to!, at);
    }
  }
  const text = self.value;
  // Check expansion before making the first copy. A second scan is only
  // needed when the upper bound could overflow the target's Py_ssize_t.
  const growth = data.length - old.length;
  const max = limit < 0 ? text.length + 1 : Math.min(limit, text.length + 1);
  if (growth * max > MAX_SSIZE - text.length) {
    const changes = Math.min(max, occurrences(text, old, 0, text.length));
    if (growth * changes > MAX_SSIZE - text.length) return raise("OverflowError", "replace bytes is too long", at);
  }
  let start = 0,
    result = "";
  for (let n = 0; n !== limit; n++) {
    const i = old ? locate(text, old, start) : n;
    if (i < 0 || i > text.length) break;
    result += text.slice(start, i) + data;
    start = i + old.length;
  }
  if (self.kind === "bytes" && !start && !result) return self;
  return binaryResult(self, result + text.slice(start));
});

export const BYTE_PARTS = {
  partition: partition(false),
  rpartition: partition(true),
  removeprefix: remove(false),
  removesuffix: remove(true),
  strip: strip("strip"),
  lstrip: strip("lstrip"),
  rstrip: strip("rstrip"),
  split: split(false),
  rsplit: split(true),
  splitlines: lines,
  replace,
};
