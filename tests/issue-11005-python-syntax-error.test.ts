// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython syntax errors and set comprehensions on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("normalizes iterables and validates location arity", async () => {
    await check(
      String.raw`for data in [(), (1,), ("a", 3, 5), ("a", 3, 5, "word"), ("a", 3, 5, "word", None), ["a", 3, 5, "word", 4, 6], ("a", 3, 5, "word", 4, 6, ("before", 2, "line")), tuple(range(8)), None, iter([None, 1, None, "a"])]:
    try:
        error = SyntaxError("bad", data)
    except TypeError as exc:
        print(type(exc).__name__, str(exc))
    else:
        print(error.filename, error.lineno, error.offset, error.text, error.end_lineno, error.end_offset, error._metadata, error.print_file_and_line)
`,
      `TypeError function takes at least 4 arguments (0 given)
TypeError function takes at least 4 arguments (1 given)
TypeError function takes at least 4 arguments (3 given)
a 3 5 word None None None None
TypeError end_offset must be provided when end_lineno is provided
a 3 5 word 4 6 None None
a 3 5 word 4 6 ('before', 2, 'line') None
TypeError function takes at most 7 arguments (8 given)
TypeError 'NoneType' object is not iterable
None 1 None a None None None None
`,
    );
  });
  it("renders real string contents and exact C long line numbers", async () => {
    await check(
      String.raw`class N(int): pass
class S(str):
    def rsplit(self, *args):
        return ["wrong"]
    def __str__(self):
        return "wrong"
for path, line in [(None, None), ("", 5), ("dir/", None), ("a/b/c", 3), (S("f.txt"), True), (S("p/s.py"), N(4)), (42, 4), (None, 2 ** 80), ("f", -(2 ** 80)), ("name", 2**31)]:
    print(str(SyntaxError("error", (path, line, 0, ""))))
`,
      `error
error (, line 5)
error ()
error (c, line 3)
error (f.txt)
error (s.py)
error (line 4)
error (line -1)
error (f, line -1)
error (name, line -1)
`,
    );
  });
  it("resets omitted end positions and metadata on reinitialization", async () => {
    await check(
      String.raw`for cls in (SyntaxError, IndentationError, TabError):
    exc = cls()
    print(exc.args, exc.msg, exc._metadata, exc.print_file_and_line, str(exc))
    exc.__init__("first", ("f", 2, 1, "x", 3, 4, ("s", 1, "w")))
    print(exc.args, exc._metadata)
    exc.__init__()
    print(exc.msg, exc._metadata, exc.end_lineno)
    exc.__init__("second", ("g", 1, 2, "y"))
    print(exc._metadata, exc.end_lineno, exc.end_offset)
    try: exc.__init__("third", ("h", 8, 3, "z", 10))
    except TypeError as err: print(exc.filename, exc.end_lineno, str(err))
`,
      `() None None None None
('first', ('f', 2, 1, 'x', 3, 4, ('s', 1, 'w'))) ('s', 1, 'w')
first ('s', 1, 'w') 3
None None None
h 10 end_offset must be provided when end_lineno is provided
() None None None None
('first', ('f', 2, 1, 'x', 3, 4, ('s', 1, 'w'))) ('s', 1, 'w')
first ('s', 1, 'w') 3
None None None
h 10 end_offset must be provided when end_lineno is provided
() None None None None
('first', ('f', 2, 1, 'x', 3, 4, ('s', 1, 'w'))) ('s', 1, 'w')
first ('s', 1, 'w') 3
None None None
h 10 end_offset must be provided when end_lineno is provided
`,
    );
  });
  it("preserves iterator errors across the builtin constructor", async () => {
    await check(
      String.raw`class Missing: pass
class Incorrect:
    def __iter__(self):
        return 2
class Interrupted:
    def __iter__(self):
        yield "f"
        raise ValueError("broken")
for data in (Missing(), Incorrect(), Interrupted()):
    try:
        SyntaxError("bad", data)
    except (TypeError, ValueError) as error:
        print(type(error).__name__, error.args)
`,
      `TypeError ("'Missing' object is not iterable",)
TypeError ("iter() returned non-iterator of type 'int'",)
ValueError ('broken',)
`,
    );
  });
  it("uses CPython set insertion order for integer and callable comprehensions", async () => {
    await check(
      String.raw`values = [33, 1, 65, 17, 49, 33, 2, 0]
print(list({x for x in values}))
print(list({x for x in values}) == list(set(values)))
funcs = {lambda i=i: i for i in range(8)}
print(sorted(f() for f in funcs))
print(len(set(funcs)), list(funcs) == list(funcs))
`,
      `[0, 65, 33, 1, 2, 49, 17]
True
[0, 1, 2, 3, 4, 5, 6, 7]
8 True
`,
    );
  });
});
