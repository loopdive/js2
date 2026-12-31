// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { DeclaredTypes } from "../src/backend/linear/declared-types.js";
import { LiveHeap } from "../src/backend/linear/live-heap.js";
import { Layouts } from "../src/backend/linear/record-layout.js";
import { FIRST_ADDRESS } from "../src/shared/contracts/linear-memory-layout.js";
import { BLOCK_HEADER } from "../src/shared/contracts/quickjs-layout.js";
import { I32, I64 } from "../src/wasm/model/instruction-builders.js";

it("keeps a traversable filler on each side of the static text boundary", () => {
  const types = new DeclaredTypes(
    [
      { kind: "array", name: "numbers", element: I32, mutable: true },
      { kind: "struct", name: "box", fields: [{ name: "value", type: I64, mutable: true }] },
    ],
    true,
    0,
  );
  const numbers = types.range(0).first;
  const box = types.range(1).first;
  // Two unused arrays end the prefix. Two unused boxes and one live box follow.
  const block = BLOCK_HEADER.size + 8;
  const start = FIRST_ADDRESS;
  const textEnd = start + 2 * block;
  const live = textEnd + 2 * block;
  const end = live + block;
  const memory = new ArrayBuffer(end);
  new Uint32Array(memory, start).set([numbers, 2, 1, 2, numbers, 2, 3, 4]);
  new Uint32Array(memory, textEnd).set([box, 1, 5, 0, box, 1, 6, 0, box, 1, 7, 0]);

  const heap = new LiveHeap(types, new Layouts(types), memory, { start, textEnd, end });
  heap.integer(live + BLOCK_HEADER.size);
  const image = heap.image(0)!;
  const filler = [numbers, 6, 0, 0, 0, 0, 0, 0];
  expect([...new Uint32Array(image.buffer, start)]).toEqual([...filler, ...filler, box, 1, 7, 0]);
});
