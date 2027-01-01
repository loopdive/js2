// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reference output from the CPython 3.14.6 WASI guest. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython instruction metadata on %s", (backend) => {
  async function run(text: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    const result = await runPython(binary);
    expect(result.error).toBeUndefined();
    return result.output;
  }
  it("reads imported source after chdir while the caller has a suspended generator", async () => {
    const source = "\n\nx=42\n";
    const text = `import os
def pause():
    yield 1
caller=pause()
print(next(caller))
os.chdir("/tmp")
import helper
with open(helper.__file__,encoding="utf-8") as f:
    data=f.read()
print(helper.__file__, repr(data), compile(data, helper.__file__, "exec").co_firstlineno)
`;
    const binary = compileEvaluatedPython(
      { name: "main.py", text },
      (name) => (name === "helper" ? { name: "helper.py", text: source } : undefined),
      { backend },
    );
    expect(await runPython(binary)).toMatchObject({ output: "1\n/helper.py '\\n\\nx=42\\n' 1\n", error: undefined });
  });
  it("decodes extended arguments with the original dis module", async () => {
    expect(
      await run(String.raw`import opcode, dis
print(len(opcode.opname),len(dis.opmap), len(dis.hasconst))
ops = dis.opmap
code = bytes([ops["EXTENDED_ARG"], 1, ops["LOAD_CONST"], 42, ops["RETURN_VALUE"], 0])
print(list(dis._unpack_opargs(code)))
print(dis.findlabels(code))
for ins in dis._get_instructions_bytes(code):
    print(ins.opname, ins.arg, ins.offset)
`),
    ).toBe(`267 154 1
[(0, 0, 69, 1), (2, 0, 82, 298), (4, 4, 35, None)]
[]
EXTENDED_ARG 1 0
LOAD_CONST 298 2
RETURN_VALUE None 4
`);
  });
  it("checks integer conversions, table ownership and executor availability", async () => {
    expect(
      await run(String.raw`import _opcode as op
class Index:
    def __index__(self): return 3
def probe(fn, *args, **kw):
    try: print(fn(*args, **kw))
    except Exception as e: print(type(e).__name__, e)
probe(op.stack_effect, Index())
probe(op.get_executor, None, 1)
probe(op.get_executor, code=probe.__code__, offset=1)
probe(op.stack_effect, 1, 1<<35)
probe(op.stack_effect, 1, jump=1)
probe(op.stack_effect, 1, 1.0)
probe(op.has_arg, "1")
probe(op.stack_effect, -1)
probe(op.is_valid, 2**32)
print(op.get_specialization_stats(), op.ENABLE_SPECIALIZATION, op.ENABLE_SPECIALIZATION_FT)
for f in (op.get_intrinsic1_descs, op.get_intrinsic2_descs, op.get_nb_ops, op.get_special_method_names):
    a = f()
    print(len(a), a[0], a[-1], a is f())
`),
    ).toBe(`ValueError invalid opcode or oparg
TypeError expected a code object, not 'NoneType'
RuntimeError Executors are not available in this build
OverflowError Python int too large to convert to C long
ValueError stack_effect: jump must be False, True or None
TypeError 'float' object cannot be interpreted as an integer
TypeError 'str' object cannot be interpreted as an integer
ValueError invalid opcode or oparg
OverflowError Python int too large to convert to C int
None 1 1
12 INTRINSIC_1_INVALID INTRINSIC_TYPEALIAS False
6 INTRINSIC_2_INVALID INTRINSIC_SET_TYPEPARAM_DEFAULT False
27 ('NB_ADD', '+') ('NB_SUBSCR', '[]') False
4 __enter__ __aexit__ False
`);
  });
  it("starts a new compilation unit at line one in every source mode", async () => {
    expect(
      await run(String.raw`for mode, text in (("exec","\n\nx=1"), ("eval","\n\n1"), ("single","\n\nx=1")):
    code=compile(text,"source.py",mode)
    print(code.co_name, code.co_firstlineno, code.co_filename)
`),
    ).toBe(`<module> 1 source.py
<module> 1 source.py
<module> 1 source.py
`);
  });
  it("combines opcode sets and stops a union at the first unhashable key", async () => {
    expect(
      await run(String.raw`import dis
args = set(dis.hasarg)
targets = set(dis.hasjump + dis.hasexc)
print(len(args.union(targets)),len(args),len(targets))
for cls in (set, frozenset):
    a=cls([1, 2])
    b=a.union((2, 3), (i for i in [3, 4]), {5: 1})
    print(type(b).__name__, b == {1, 2, 3, 4, 5}, len(a), a.union() is a)
    items=iter([1, [], 2])
    try: a.union(items)
    except TypeError as e: print(e, next(items))
`),
    ).toBe(`101 101 19
set True 2 False
cannot use 'list' as a set element (unhashable type: 'list') 2
frozenset True 2 False
cannot use 'list' as a set element (unhashable type: 'list') 2
`);
  });

  // Hash all 269 guest output lines, including invalid opcodes and pseudo
  // instructions. Reproduce with the same source under CPython 3.14.6.
  it("matches every opcode predicate and all three stack effect branches", async () => {
    const rows = await run(`import _opcode as op
predicates = (op.is_valid, op.has_arg, op.has_const, op.has_name, op.has_jump, op.has_free, op.has_local, op.has_exc)
for code in range(-1, 268):
    row = [int(f(code)) for f in predicates]
    for arg in (0, 3, 257):
        for jump in (None, False, True):
            try:
                row.append(op.stack_effect(code, arg, jump=jump))
            except ValueError:
                row.append(None)
    print(code, row)
`);
    expect(rows.trimEnd().split("\n")).toHaveLength(269);
    expect(createHash("sha256").update(rows).digest("hex")).toBe(
      "c87e3ffe0ade908f055ad63c10a70c24c9c57eb7b2ae437e40e08d1c5e0e9aa9",
    );
  }, 45000);
});
