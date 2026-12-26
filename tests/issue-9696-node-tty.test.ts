// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9696 — Node's own `tty`, where no descriptor is a terminal.

import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `
import { openSync } from "node:fs";
import tty from "node:tty";
const say = (...values) => process.stdout.write(values.join(" ") + "\\n");
const failure = (action) => { try { return action(); } catch ({ name, code, message }) { return [name, code, message]; } };
const file = openSync("file", "w");
say(tty.isatty(file), tty.isatty(99), tty.isatty(-1), tty.isatty("1"));
say(failure(() => new tty.ReadStream(file)));
say(failure(() => new tty.WriteStream(-1)));
say(tty.WriteStream.prototype.getColorDepth({ TERM: "xterm-256color" }));
`;

it("#9696 a WASI command has the `tty` of Node", { timeout: 900_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(node.lines[0]).toBe("false false false false");
  expect(wasi.lines).toEqual(node.lines);
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});

it("#9696 a program without a system asks for a terminal", { timeout: 300_000 }, async () => {
  const program = `import { isatty } from "node:tty"; console.log(String(isatty(1)));`;
  expect(await runOnIrPath(program)).toEqual({ printed: "false\n", errors: [] });
});
