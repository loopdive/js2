// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython's groupby_step, groupby_next and _grouper_next share one lookahead. */
import { GROUPBY_DATA } from "../../../../stdlib/generated/python-groupby.js";
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { Raised } from "../errors.js";
import { exceptionOf, raiseInstance } from "../exceptions.js";
import { type Evaluator, positional } from "../evaluator.js";
import { iteratorOf, MAX_PASSES } from "../iteration.js";
import { isItem, isKnownTrue } from "../operators.js";
import { type Arguments, Cells, IteratorObject, NONE, tuple, type Value } from "../values.js";
import { kernelModule } from "./standalone-kernel.js";

export const GROUPBY_API = `
from _staged import groupby as _groupby

class groupby:
    __slots__ = ('_keys', '_claim')

    def __init__(self, *args, **kwargs):
        self._keys, self._claim = _groupby(*args, **kwargs)

    def __iter__(self):
        return self

    def __next__(self):
        key = next(self._keys)
        return key, _grouper(self, key)


class _grouper:
    __slots__ = ('_items',)

    def __init__(self, parent, tgtkey, /):
        if not isinstance(parent, groupby):
            raise TypeError("_grouper() argument 1 must be itertools.groupby, not " + type(parent).__name__)
        self._items = parent._claim(tgtkey)

    def __iter__(self):
        return self

    def __next__(self):
        return next(self._items)
`;

const compiled = kernelModule(GROUPBY_DATA);
const fields = ["target", "key", "item"] as const;

interface Kernel {
  readonly memory: WebAssembly.Memory;
  state(): number;
  claim(target: number): void;
  load(target: number, key: number, item: number, keyed: number): void;
  advance(inner: number): number;
}

interface Callbacks {
  pull(): number;
  apply(item: number): number;
  equal(left: number, right: number): number;
}

// Reuse an idle instance, never an active parent's scratch memory. Nested
// groupby objects may be iterating a group of the outer one as their input.
class Frame {
  calls?: Callbacks;
  readonly kernel = new WebAssembly.Instance(compiled(), {
    python: {
      pull: () => this.calls!.pull(),
      apply: (item: number) => this.calls!.apply(item),
      equal: (a: number, b: number) => this.calls!.equal(a, b),
    },
  }).exports as unknown as Kernel;
  readonly state = new Uint32Array(this.kernel.memory.buffer, this.kernel.state(), 3);
}

let idle: Frame | undefined;

// Materialize failures from user protocols before they cross the library frame.
function protocol<T>(run: Evaluator, call: () => T): T {
  try {
    return call();
  } catch (error) {
    if (error instanceof Raised && !error.value) exceptionOf(run, error);
    throw error;
  }
}

export function groupby(run: Evaluator, { values, keywords }: Arguments, at: Node): Value {
  const count = values.length + keywords.size;
  const fail = (message: string) => raiseInstance(run, "TypeError", message, at);
  if (count > 2) return fail("groupby() takes at most 2 arguments (" + count + " given)");
  const iterable = values[0] ?? keywords.get("iterable");
  if (!iterable) return fail("groupby() missing required argument 'iterable' (pos 1)");
  if (values.length && keywords.has("iterable"))
    return fail("argument for groupby() given by name ('iterable') and position (1)");
  for (const name of keywords.keys())
    if (name !== "key" && name !== "iterable")
      return fail("groupby() got an unexpected keyword argument '" + name + "'");
  const key = values[1] ?? keywords.get("key") ?? NONE;
  const source = protocol(run, () => iteratorOf(run, iterable, at));
  const cells = new Cells();
  let active: Frame | undefined;

  const handles: (Value | undefined)[] = [undefined]; // NULL is distinct from Py_None.
  // Skipping a long group must not root the entire group. At an outer
  // pull only the three fields in C are live. Reentry may also hold local
  // snapshots, so reserve fresh handles until the outer call returns.
  let slot = 0;
  function hold(item?: Value) {
    if (!item) return 0;
    if (!slot || !active) return handles.push(item) - 1;
    while (active.state.includes(slot)) slot++;
    handles[slot] = item;
    return slot++;
  }
  const retained = () => tuple([source, key, ...cells.values()]);

  function begin(node: Node): Frame {
    const frame = idle ?? new Frame();
    idle = undefined;

    let steps = 0;
    frame.calls = {
      pull() {
        if (!run.live && steps++ >= MAX_PASSES) refuse("groupby exceeds the iteration limit", node);
        if (slot) slot = 1;
        return hold(source.next(node));
      },
      apply: (item) => hold(run.call(key, positional(handles[item]!), node)),
      equal: (a, b) => Number(isKnownTrue(run, isItem(run, handles[a]!, handles[b]!, node), node)),
    };
    frame.kernel.load(hold(cells.get("target")), hold(cells.get("key")), hold(cells.get("item")), Number(key !== NONE));
    const member = cells.get("member");
    if (member) frame.kernel.claim(hold(member));
    return frame;
  }

  // Commit even on a Python exception. The source has already advanced,
  // but a failed key call must not overwrite the previous buffered item.
  function finish(frame: Frame) {
    const save = (name: string, value?: Value) => {
      if (value === cells.get(name)) return;
      if (value) run.heap.set(cells, name, value);
      else run.heap.delete(cells, name, false);
    };
    for (const [i, name] of fields.entries()) save(name, handles[frame.state[i]!]);
    handles.length = 1;
    slot = 0;
    frame.calls = undefined;
    active = undefined;
    idle = frame;
  }

  function advance(node: Node, child?: IteratorObject): Value | undefined {
    if (child && child !== cells.get("group")) return;
    if (!child) {
      run.heap.delete(cells, "group", false);
      run.heap.delete(cells, "member", false);
    }
    const step = (frame: Frame) => handles[frame.kernel.advance(Number(!!child))];
    // A reentrant key or comparison must see the in-flight C state.
    if (active) {
      slot = 0;
      return step(active);
    }
    const frame = begin(node);
    active = frame;
    slot = child ? 0 : 1;
    try {
      return protocol(run, () => step(frame));
    } finally {
      finish(frame);
    }
  }

  const keys = new IteratorObject("groupby", (node) => advance(node), undefined, undefined, retained);
  return tuple([
    keys,
    {
      kind: "builtin",
      name: "_claim",
      call({ values: [target] }, node) {
        if (!target) return raiseInstance(run, "TypeError", "missing group key", node);
        const child: IteratorObject = new IteratorObject(
          "_grouper",
          (n) => advance(n, child),
          undefined,
          undefined,
          retained,
        );
        run.heap.set(cells, "group", child);
        run.heap.set(cells, "member", target);
        if (active) {
          slot = 0;
          active.kernel.claim(hold(target));
        }
        return child;
      },
    },
  ]);
}
