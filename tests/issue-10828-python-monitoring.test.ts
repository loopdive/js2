// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured with the project's CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("sys.monitoring on %s", (backend) => {
  const build = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(build(text))).toMatchObject({ output, error: undefined });
  }
  it("exposes the sys attribute, validates tools and normalizes event masks", async () => {
    await check(
      `import sys
from sys import monitoring as m
print(m is sys.monitoring, m.__name__, 'sys.monitoring' in sys.modules)
try: import sys.monitoring
except ModuleNotFoundError as e: print(e)
print(type(m.events).__name__, m.DEBUGGER_ID, m.COVERAGE_ID, m.PROFILER_ID, m.OPTIMIZER_ID)
print(m.events.NO_EVENTS, m.events.BRANCH, m.events.C_RAISE)
def check(method,*args):
    try: print(method(*args))
    except Exception as e: print(type(e).__name__, e)
check(m.get_tool,6)
check(m.use_tool_id,1,42)
check(m.use_tool_id,1,'coverage')
check(m.use_tool_id,1,'again')
print(m.get_tool(1))
check(m.set_events,0,0)
check(m.register_callback,1,3,None)
check(m.set_events,1,m.events.C_RAISE)
for event in (m.events.BRANCH, m.events.CALL | m.events.C_RAISE | m.events.C_RETURN, 0):
    m.set_events(1,event)
    print(m.get_events(1),m._all_events())
check(m.free_tool_id,1)
print(m.get_tool(1))
`,
      `True sys.monitoring False
No module named 'sys.monitoring'; 'sys' is not a package
SimpleNamespace 0 1 2 5
0 262144 131072
ValueError invalid tool 6 (must be between 0 and 5)
ValueError tool name must be a str
None
ValueError tool 1 is already in use
coverage
ValueError tool 0 is not in use
ValueError The callback can only be set for one event at a time
ValueError cannot set C_RETURN or C_RAISE events independently
768 {'BRANCH_LEFT': 2, 'BRANCH_RIGHT': 2}
16 {'CALL': 2}
0 {}
None
None
`,
    );
  });
  it("disables individual sites until restart and expires cleared registrations", async () => {
    await check(
      `import sys
m = sys.monitoring
print(m.DISABLE is m.MISSING, type(m.DISABLE).__name__, type(m.MISSING).__name__)
def target(x):
    y = x + 1
    return y
def callback(code, line):
    print(code.co_name, line - code.co_firstlineno)
    return m.DISABLE
print(m.get_events(1), m.get_local_events(1, target.__code__))
m.use_tool_id(1, "coverage")
print(m.register_callback(1, m.events.LINE, callback))
m.set_local_events(1, target.__code__, m.events.LINE)
print(m.get_events(1), m.get_local_events(1, target.__code__),m._all_events())
print(target(1),target(2))
m.restart_events()
print(target(3))
m.clear_tool_id(1)
print(m.get_tool(1), m.get_local_events(1,target.__code__))
print(target(4))
m.free_tool_id(1)
print(m.get_tool(1))
`,
      `False object object
0 0
None
0 32 {}
target 1
target 2
2 3
target 1
target 2
4
coverage 32
5
None
`,
    );
  });
  it("visits for headers on back edges and invalidates each code object lazily", async () => {
    await check(
      `from sys import monitoring as m
def target(n):
    total = 0
    for i in range(n):
        total += i
    return total
def cb(code, line):
    out.append((code.co_name, line - code.co_firstlineno))
out = []
m.use_tool_id(0, "lines")
m.register_callback(0, m.events.LINE, cb)
m.set_local_events(0, target.__code__, m.events.LINE)
print(target(3), out)
m.clear_tool_id(0)
print(m.get_local_events(0,target.__code__))
m.register_callback(0, m.events.LINE, cb)
out.clear()
print(target(1), out)
print(m.get_local_events(0,target.__code__))
m.free_tool_id(0)
`,
      `3 [('target', 1), ('target', 2), ('target', 3), ('target', 2), ('target', 3), ('target', 2), ('target', 3), ('target', 2), ('target', 4)]
32
0 []
0
`,
    );
  });
  it("visits higher IDs first and isolates disabled sites across tools on continue", async () => {
    await check(
      `from sys import monitoring as m
def target(n):
    while n:
        n -= 1
        if n: continue
    return n
def cb0(code, line):
    out.append((0, line-code.co_firstlineno))
def cb1(code, line):
    out.append((1, line-code.co_firstlineno))
    return m.DISABLE
out = []
for i, cb in enumerate((cb0, cb1)):
    m.use_tool_id(i, "watch")
    m.register_callback(i, m.events.LINE, cb)
    m.set_local_events(i, target.__code__, m.events.LINE)
print(target(2), out)
for i in range(2): m.free_tool_id(i)
`,
      `0 [(1, 1), (0, 1), (1, 2), (0, 2), (1, 3), (0, 3), (0, 1), (0, 2), (0, 3), (0, 1), (1, 4), (0, 4)]
`,
    );
  });
  it("validates code, C integers and local masks before installation", async () => {
    await check(
      `import sys
m=sys.monitoring
def f(): pass
def check(method,*args):
    try: print(method(*args))
    except Exception as e: print(type(e).__name__,str(e))
m.use_tool_id(0,"probe")
for value in (0,-1,m.events.RAISE,m.events.C_RAISE,2**20):
    check(m.set_local_events,0,f.__code__,value)
check(m.get_local_events,3,1)
check(m.set_local_events,1,None,0)
check(m.register_callback,0,1,1)
check(m.register_callback,0,1,None)
check(m.set_events,0,m.events.C_RAISE)
check(m.set_events,0,-1)
check(m.set_events,0,2**20)
check(m.register_callback,0,-1,None)
check(m.get_events,2**31)
check(m.use_tool_id,6,None)
`,
      `None
ValueError invalid local event set 0xfff8ffff
ValueError invalid local event set 0x800
ValueError cannot set C_RETURN or C_RAISE events independently
ValueError invalid local event set 0x100000
TypeError code must be a code object
TypeError code must be a code object
None
1
ValueError cannot set C_RETURN or C_RAISE events independently
ValueError invalid event set 0xffffffff
ValueError invalid event set 0x100000
ValueError The callback can only be set for one event at a time
OverflowError Python int too large to convert to C int
ValueError invalid tool 6 (must be between 0 and 5)
`,
    );
  });

  it("refuses unsupported execution events before pretending to trace them", () => {
    const setup = `from sys import monitoring as m
def target(): pass
def cb(*args): pass
m.use_tool_id(1, "probe")
`;
    expect(() =>
      build(
        setup +
          `m.register_callback(1,m.events.CALL,cb)
m.set_events(1,m.events.CALL)`,
      ),
    ).toThrow(/global callbacks/);
    expect(() => build(setup + `m.set_local_events(1,target.__code__,m.events.JUMP)`)).toThrow(
      /only supports local LINE/,
    );
  });
});
