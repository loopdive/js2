// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3982 ReactDOM upstream-suite compiler blockers ()", () => {
  itAnswersAsNode([
    [
      "reuses a transitively capturing nested function value in sibling object literals",
      `function moduleFactory() {
  var current = 2;
  function impl(a, b, c, d) { return current + a + b + c + d; }
  function update(a, b) { return impl(1, 2, a, b); }
  var first = { useEffect: update };
  var second = { useEffect: update };
  return second.useEffect;
}
var effect = moduleFactory();
export function probe(): number { return effect(3, 4); }`,
      { probe: [] },
    ],
    [
      "stabilizes a captured object local before an out-of-shape property write",
      `function moduleFactory() {
  function read() { return dispatcher.value; }
  var dispatcher = { value: 7 };
  dispatcher.extra = 1;
  var exports = { read: read };
  return exports;
}
var module = moduleFactory();
export function probe(): number { return module.read(); }`,
      { probe: [] },
    ],
    [
      "keeps concrete descriptor literals typed when a dynamic write shares a field name",
      `function writeAny(target: any, value: any) { target.value = value; }
var expected = { value: "filter", writable: false, enumerable: false, configurable: true };
writeAny({}, { unrelated: 1 });
export function probe(): number {
  return expected.value === "filter" && expected.configurable ? 1 : 0;
}`,
      { probe: [] },
    ],
    [
      "initializes a Map captured by a nested registration helper",
      `function moduleFactory() {
  var events = new Map(), names = "abort click".split(" ");
  function register(name) { events.set(name, name); }
  names.forEach(register);
  return events.size;
}
export function probe() { return moduleFactory(); }`,
      { probe: [] },
    ],
    [
      "routes incompatible dynamic object-field shapes through the sidecar",
      `function sharedModule() {
  var exports = { internals: { d: { oldValue: 1 } } };
  return exports;
}
var shared = sharedModule();
shared.internals.d = { newValue: 7 };
export function probe() { return shared.internals.d.newValue; }`,
      { probe: [] },
    ],
    [
      "preserves a module-exported object alias when replacing a nested field",
      `function sharedModule() {
  function noop() { return 0; }
  var Internals = { d: { f: noop } };
  var exports = {
    internals: Internals,
    flush: function () { return Internals.d.f(); }
  };
  return exports;
}
var shared = sharedModule();
shared.internals.d = { f: function () { return 42; } };
export function probe() { return shared.flush(); }`,
      { probe: [] },
    ],
    [
      "keeps module-init flag fixups on delete-aware writes cloned through finally",
      `export function probe() {
  var value = { current: 0, removed: 1 };
  delete value.removed;
  try {
    value.current = 3;
  } finally {
    value.current = 7;
  }
  return value.current;
}`,
      { probe: [] },
    ],
    [
      "keeps captured callback locals inside nested map helpers in range",
      `function reactModule() {
  function mapIntoArray(children, array, escapedPrefix, nameSoFar, callback) {
    return callback(children);
  }
  function mapChildren(children, func, context) {
    if (null == children) return children;
    var result = [], count = 0;
    mapIntoArray(children, result, "", "", function (child) {
      return func.call(context, child, count++);
    });
    return result;
  }
  return mapChildren;
}
export function probe() {
  var mapChildren = reactModule();
  return mapChildren(1, function (value, index) { return value + index; }, null)[0];
}`,
      { probe: [] },
    ],
    [
      "concatenates host arrays returned by String.prototype.split",
      `export function probe() {
  var mediaEventTypes = "abort canplay".split(" ");
  return "cancel close".split(" ").concat(mediaEventTypes).length;
}`,
      { probe: [] },
    ],
    [
      "preserves function expressions assigned to CommonJS-style exports",
      `function sharedModule() {
  var exports = {};
  exports.createPortal = function () { return 0; };
  exports.flushSync = function () { return 0; };
  exports.version = "1";
  return exports;
}
function clientModule() {
  var exports = {};
  var offset = 1;
  function one() { return 1; }
  function two() { return 2; }
  function three() { return 3; }
  function four() { return 4; }
  exports.createRoot = function (value) {
    return value + offset + one() + two() + three() + four() - 10;
  };
  exports.hydrateRoot = function () { return 0; };
  exports.version = "1";
  return exports;
}
var shared = sharedModule();
var client = clientModule();
export function probe() { return client.createRoot(4); }`,
      { probe: [] },
    ],
    [
      "captures an assigned client module in a nested async helper",
      `function clientModule() {
  var exports = {};
  exports.createRoot = function (value) { return value + 1; };
  return exports;
}
var clientModuleValue = clientModule();
export async function probe() {
  let client;
  client = clientModuleValue;
  async function run(value) {
    return client.createRoot(value);
  }
  return await run(4);
}`,
      { probe: [] },
    ],
    [
      "keeps multiple assigned async-helper captures in declaration order",
      `var reactValue = { createElement: function () { return 2; } };
var sharedValue = { flushSync: function (callback) { return callback(); } };
var clientValue = { createRoot: function (value) { return value + 1; } };
export async function probe() {
  try {
  let React;
  let ReactDOMClient;
  let act;
  React = reactValue;
  ReactDOMClient = clientValue;
  act = async function (callback) {
    var result;
    sharedValue.flushSync(function () { result = callback(); });
    if (result !== null && result !== undefined && typeof result.then === "function") await result;
    return result;
  };
  async function run(value) {
    const root = ReactDOMClient.createRoot(value);
    await act(function () { return React.createElement(); });
    return root;
  }
  React = reactValue;
  return await run(4);
  } catch (error) {
    throw error;
  }
}`,
      { probe: [] },
    ],
    [
      "constructs a runtime-selected local constructor value",
      `declare var AbortController: {
  new (): { signal: { aborted: boolean } };
};
var AbortControllerLocal =
  typeof AbortController !== "undefined"
    ? AbortController
    : function () {
        this.signal = { aborted: false };
      };
export function probe() {
  var controller = new AbortControllerLocal();
  return controller.signal.aborted ? 0 : 1;
}`,
      { probe: [] },
    ],
    [
      "shares a replaced nested dispatcher across CommonJS module objects",
      `function sharedModule() {
  var exports = {};
  var Internals = { d: { f: function () { return 0; } } };
  exports.internals = Internals;
  exports.flush = function (callback) {
    callback();
    return Internals.d.f();
  };
  return exports;
}
var shared = sharedModule();
function clientModule() {
  var linked = shared.internals;
  linked.d = { f: function () { return 42; } };
}
clientModule();
export function probe() {
  return shared.flush(function () {});
}`,
      { probe: [] },
    ],
    [
      "runs a shared dispatcher from finally when the try returns",
      `function sharedModule() {
  var exports = {};
  var Internals = { p: 0, d: { f: function () { return 0; } } };
  exports.internals = Internals;
  exports.flush = function (callback) {
    var previousPriority = Internals.p;
    try {
      Internals.p = 2;
      if (callback) return callback();
    } finally {
      Internals.p = previousPriority;
      Internals.d.f();
    }
  };
  return exports;
}
var shared = sharedModule();
var committed = 0;
function clientModule() {
  var linked = shared.internals;
  var previousDispatcher = linked.d;
  linked.d = {
    f: function () {
      previousDispatcher.f();
      committed = 42;
    }
  };
}
clientModule();
export function probe() {
  shared.flush(function () { return 7; });
  return committed;
}`,
      { probe: [] },
    ],
    [
      "links two function-constructor instances through an initially-null field",
      `function clientModule() {
  function makeLaneMap(value) { return [value, value]; }
  function RootNode(containerInfo) {
    this.containerInfo = containerInfo;
    this.current = null;
    this.expirationTimes = makeLaneMap(-1);
  }
  function FiberNode(tag) {
    this.tag = tag;
    this.stateNode = null;
    this.updateQueue = null;
  }
  function createFiberRoot(containerInfo) {
    containerInfo = new RootNode(containerInfo);
    var fiber = new FiberNode(3);
    containerInfo.current = fiber;
    fiber.stateNode = containerInfo;
    fiber.updateQueue = {};
    return fiber;
  }
  return { createFiberRoot: createFiberRoot };
}
var client = clientModule();
export function probe(containerInfo) {
  var fiber = client.createFiberRoot(containerInfo);
  return fiber.tag === 3 && fiber.updateQueue !== null && fiber.stateNode !== null ? 1 : 0;
}`,
      { probe: [3] },
    ],
    [
      "preserves nested void-call side effects in a logical comma expression",
      `function clientModule() {
  var scheduled = 0;
  var entangled = 0;
  function schedule(root, fiber, lane) {
    scheduled = root.value + fiber.value + lane;
  }
  function entangle(root, fiber, lane) {
    entangled = root.value + fiber.value + lane;
  }
  function update(element, root, fiber, lane) {
    element !== null &&
      (schedule(root, fiber, lane),
       entangle(root, fiber, lane));
    return scheduled * 10 + entangled;
  }
  return { update: update };
}
var client = clientModule();
export function probe() {
  return client.update({}, { value: 1 }, { value: 2 }, 3);
}`,
      { probe: [] },
    ],
    [
      "preserves a trailing nested void call in an unbraced if comma body",
      `function clientModule() {
  var currentRoot = null;
  var scheduled = 0;
  function schedule(root) {
    if (root !== currentRoot)
      root === currentRoot && (scheduled = 10),
      ensureRootIsScheduled(root);
  }
  function ensureRootIsScheduled(root) {
    scheduled = root.value;
  }
  return { schedule: schedule, read: function () { return scheduled; } };
}
var client = clientModule();
export function probe() {
  client.schedule({ value: 42 });
  return client.read();
}`,
      { probe: [] },
    ],
    [
      "resolves later capturing siblings used by conditional call branches",
      `function clientModule() {
  var base = 40;
  function perform(useConcurrent) {
    return useConcurrent ? renderConcurrent() : renderSync();
  }
  function renderConcurrent() { return base + 1; }
  function renderSync() { return base + 2; }
  return { perform: perform };
}
var client = clientModule();
export function probe() { return client.perform(false); }`,
      { probe: [] },
    ],
    [
      "moves a forward callee's earlier unresolved dependency with it",
      `function clientModule() {
  var value = 0;
  function caller(run) {
    return run ? moved() : 0;
  }
  function dependency() {
    value = 42;
  }
  function moved() {
    dependency();
    return value;
  }
  return { caller: caller };
}
var client = clientModule();
export function probe() { return client.caller(true); }`,
      { probe: [] },
    ],
    [
      "preserves a bare forward sibling call after a returning conditional",
      `function clientModule() {
  var committed = 0;
  function commitWhenReady(suspend) {
    if (suspend) {
      if (suspend === 2) return;
    }
    commitRoot();
  }
  function commitRoot() {
    committed = 42;
  }
  return {
    commitWhenReady: commitWhenReady,
    read: function () { return committed; }
  };
}
var client = clientModule();
export function probe() {
  client.commitWhenReady(0);
  return client.read();
}`,
      { probe: [] },
    ],
    [
      "preserves a forward sibling call in a conditional comma result",
      `function clientModule() {
  var called = 0;
  function flush(canFlush) {
    return canFlush ? (flushAcrossRoots(), false) : true;
  }
  function flushAcrossRoots() {
    called = 42;
  }
  return {
    flush: flush,
    read: function () { return called; }
  };
}
var client = clientModule();
export function probe() {
  client.flush(true);
  return client.read();
}`,
      { probe: [] },
    ],
    [
      "preserves forward conditional calls in terminating mutual recursion",
      `function clientModule() {
  var calls = 0;
  function flush(depth) {
    return depth > 0 ? (flushAcrossRoots(depth - 1), false) : true;
  }
  function flushAcrossRoots(depth) {
    calls += 1;
    if (depth > 0) flush(depth);
  }
  return {
    flush: flush,
    read: function () { return calls; }
  };
}
var client = clientModule();
export function probe() {
  client.flush(2);
  return client.read();
}`,
      { probe: [] },
    ],
    [
      "preserves a later capturing sibling selected as a bind target",
      `function clientModule() {
  var called = 0;
  function addListener(priority) {
    switch (priority) {
      case 1:
        var listener = dispatchEvent;
        break;
      default:
        listener = dispatchEvent;
    }
    var bound = listener.bind(null, 40);
    bound(2);
  }
  function dispatchEvent(left, right) {
    called = left + right;
  }
  return {
    addListener: addListener,
    read: function () { return called; }
  };
}
var client = clientModule();
export function probe() {
  client.addListener(1);
  return client.read();
}`,
      { probe: [] },
    ],
    [
      "threads a sibling capture past a same-named caller local",
      `function clientModule() {
  var root = 40;
  function updateOuterRoot() {
    root += 2;
    return root;
  }
  function caller(hasLocalRoot) {
    if (hasLocalRoot) {
      var root = 1;
      root += 10;
    }
    return updateOuterRoot();
  }
  return {
    caller: caller,
    readOuterRoot: function () { return root; }
  };
}
var client = clientModule();
export function probe() {
  return client.caller(true) * 100 + client.readOuterRoot();
}`,
      { probe: [] },
    ],
    [
      "preserves heterogeneous writes to an initially empty queue",
      `function clientModule() {
  var queue = [], index = 0;
  var numericFieldShape = { 2: false };
  function enqueue(fiber, shared, update, lane) {
    queue[index++] = fiber;
    queue[index++] = shared;
    queue[index++] = update;
    queue[index++] = lane;
  }
  function finish() {
    if (numericFieldShape[2]) return -1;
    var fiber = queue[0];
    var shared = queue[1];
    var update = queue[2];
    var lane = queue[3];
    var pending = shared.pending;
    if (pending === null) update.next = update;
    else {
      update.next = pending.next;
      pending.next = update;
    }
    shared.pending = update;
    return fiber.tag + update.value + lane;
  }
  return { enqueue: enqueue, finish: finish };
}
var client = clientModule();
export function probe() {
  client.enqueue({ tag: 3 }, { pending: null }, { value: 30, next: null }, 9);
  return client.finish();
}`,
      { probe: [] },
    ],
    [
      "shape-checks inline dynamic member reads before selecting a same-layout field",
      `var sharedNotPendingObject = {
  pending: false,
  data: null,
  method: null,
  action: null
};
function initialize() {
  return {
    baseState: sharedNotPendingObject,
    firstBaseUpdate: null,
    lastBaseUpdate: null,
    shared: { pending: null, lanes: 0, hiddenCallbacks: null },
    callbacks: null
  };
}
function Fiber() { this.updateQueue = null; }
export function probe() {
  var fiber = new Fiber();
  fiber.updateQueue = initialize();
  var updateQueue: any = fiber.updateQueue;
  var queue = updateQueue.shared;
  return queue === sharedNotPendingObject ? -1 : queue.pending === null ? 1 : 0;
}`,
      { probe: [] },
    ],
    [
      "resolves a later capturing sibling called from a loop body",
      `function clientModule() {
  var current = 0;
  function workLoop() {
    for (; current < 1; ) performUnit();
    return current;
  }
  function performUnit() {
    current += 42;
  }
  return { workLoop: workLoop };
}
var client = clientModule();
export function probe() { return client.workLoop(); }`,
      { probe: [] },
    ],
    [
      "calls a selected host builtin through a module-local alias",
      `var clz32 = Math.clz32 ? Math.clz32 : clz32Fallback;
function clz32Fallback(value) { return value === 0 ? 32 : 0; }
export function probe() { return clz32(1); }`,
      { probe: [] },
    ],
    [
      "preserves object fields through an aliased Object.assign call",
      `var assign = Object.assign;
export function probe() {
  var element = { type: "div" };
  var state = { element: null, cache: null };
  var payload = { element: element };
  var nextState = assign({}, state, payload);
  return nextState.element === element ? 1 : 0;
}`,
      { probe: [] },
    ],
    [
      "shape-checks host field getters used by Object.assign",
      `var assign = Object.assign;
var decoy = { other: null as any, element: null as any };
export function probe() {
  var element = { type: "div" };
  var payload = { element: element as any, other: null as any };
  var nextState: any = assign({}, payload);
  return decoy.other === null && nextState.element === element ? 1 : 0;
}`,
      { probe: [] },
    ],
    [
      "keeps a numeric local dynamic when it is reused for an object payload",
      `var assign = Object.assign;
export function probe() {
  var payload = { element: { type: "div" } };
  var updateLane = 4 & -536870913;
  updateLane = payload;
  var nextState = assign({}, { element: null }, updateLane);
  return nextState.element === payload.element ? 1 : 0;
}`,
      { probe: [] },
    ],
    [
      "passes an existing mutable capture cell to a read-only sibling",
      `function makeRunner() {
  var flag = false;
  function mutate() { flag = true; }
  function read() { return flag ? 1 : 0; }
  return function () {
    mutate();
    return read();
  };
}
var runner = makeRunner();
export function probe() { return runner(); }`,
      { probe: [] },
    ],
    [
      "walks a child list by reassigning a tree cursor parameter",
      `function Fiber(tag) {
  this.tag = tag;
  this.child = null;
  this.sibling = null;
  this.flags = 0;
  this.subtreeFlags = 0;
}
function visit(parentFiber) {
  var count = 0;
  if (parentFiber.subtreeFlags & 13886)
    for (parentFiber = parentFiber.child; parentFiber !== null; ) {
      count += parentFiber.flags & 2;
      parentFiber = parentFiber.sibling;
    }
  return count;
}
export function probe() {
  var root = new Fiber(3);
  var child = new Fiber(5);
  child.flags = 67108866;
  root.subtreeFlags = child.flags;
  root.child = child;
  return visit(root);
}`,
      { probe: [] },
    ],
    [
      "resolves mutually recursive capturing siblings used in a loop comma body",
      `function makeVisitor() {
  var seen = 0;
  var factor = 3;
  var offset = 5;
  function traverse(parent) {
    if (parent.child)
      for (parent = parent.child; parent !== null; )
        visit(parent), (parent = parent.sibling);
    return seen + offset;
  }
  function visit(node) {
    seen += (node.flags & 2) * factor;
    if (node.child) traverse(node);
  }
  return traverse;
}
var runner = makeVisitor();
export function probe() {
  var child = { flags: 2, child: null, sibling: null };
  var root = { flags: 0, child: child, sibling: null };
  return runner(root);
}`,
      { probe: [] },
    ],
  ]);
});
