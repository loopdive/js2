// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { RunningInterpreter } from "../src/compiler/python-interpreter/instance.js";
import { PYTHON_IMPORTS, runPythonInstance } from "../src/runtime/python-run.js";
import { packagedInterpreter } from "./helpers/python-interpreter.js";

async function savedProgram(text: string) {
  const guest = await RunningInterpreter.open(packagedInterpreter.module);
  for (const [path, content] of Object.entries(packagedInterpreter.library)) {
    const bytes = typeof content === "string" ? Buffer.from(content) : new Uint8Array(content);
    guest.addFile("python/lib/python3.14/" + path, bytes);
  }
  guest.start(new Map());
  guest.addFile("program/main.py", Buffer.from(text));
  guest.setMain("/program/main.py");
  guest.prepare("import uuid; uuid.uuid1()");
  return new WebAssembly.Module(guest.stored() as BufferSource);
}

async function run(module: WebAssembly.Module, word: number) {
  const env = { ...PYTHON_IMPORTS.env, __date_now: () => 1000, __random_bits: () => word };
  const result = await runPythonInstance(new WebAssembly.Instance(module, { env }));
  expect(result.error).toBeUndefined();
  return result.output.trim();
}

it("starts a fresh time UUID sequence in each restored guest, even under a frozen clock", async () => {
  const saved = await savedProgram(`import uuid, _uuid
assert _uuid.__spec__.origin == "built-in"
assert uuid._generate_time_safe is _uuid.generate_time_safe
assert not _uuid.has_stable_extractable_node
values = [uuid.uuid1() for _ in range(1024)]
first = values[0]
assert first.time == 0x01b21dd213814000 + 10_000_000
for index, value in enumerate(values):
    assert value.time == first.time + index
    assert value.version == 1 and value.variant == uuid.RFC_4122
    assert value.is_safe is uuid.SafeUUID.unknown
    assert value.node == first.node and value.node & (1 << 40)
fixed = uuid.uuid1(node=42, clock_seq=3)
assert fixed.node == 42 and fixed.clock_seq == 3
print(first.bytes[8:].hex())`);
  expect(await run(saved, 0x12121212)).toBe("9212131212121212");
  expect(await run(saved, 0x34343434)).toBe("b434353434343434");
}, 30000);

it("raises an OS error when the new invocation cannot obtain entropy", async () => {
  const saved = await savedProgram(`import _uuid
try:
    _uuid.generate_time_safe()
except OSError:
    print("unavailable")`);
  expect(await run(saved, Number.NaN)).toBe("unavailable");
}, 30000);
