// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const VISIT_NODE_RETURN_CARRIER_SOURCE = `
import { collisionWitness } from "./visit-node-collision.js";

interface NodeLike {
  kind: number;
  flags: number;
}

interface ChildNodeLike extends NodeLike {
  _brand: any;
}

type VisitResult = NodeLike | readonly NodeLike[] | undefined;
type Visitor = (node: NodeLike) => VisitResult;
type Lift = (nodes: readonly NodeLike[]) => NodeLike;

function isNodeArray(value: VisitResult): value is readonly NodeLike[] {
  return Array.isArray(value);
}

function extractSingleNode(nodes: readonly NodeLike[]): NodeLike | undefined {
  return nodes.length === 1 ? nodes[0] : undefined;
}

function visitNode(node: NodeLike, visitor: Visitor, lift?: Lift): NodeLike | undefined {
  if (node === undefined) {
    return node;
  }
  const visited = visitor(node);
  let visitedNode: NodeLike | undefined;
  if (visited === undefined) {
    return undefined;
  } else if (isNodeArray(visited)) {
    visitedNode = (lift || extractSingleNode)(visited);
  } else {
    visitedNode = visited;
  }
  return visitedNode;
}

function direct(node: NodeLike): VisitResult {
  return node;
}

function array(node: NodeLike): VisitResult {
  return [node];
}

export function test(): number {
  const node: ChildNodeLike = { kind: 7, flags: 1, _brand: 0 };
  const first = visitNode(node, direct);
  const second = visitNode(first || node, array);
  return (first ? first.kind : 0) * 100 + (second ? second.flags : 0) * 10 + collisionWitness();
}
`;

const VISIT_NODE_COLLISION_SOURCE = `
function visitNode<T>(cbNode: (value: number) => T, value: number): T {
  return cbNode(value);
}

function opaque(value: number): any {
  return value;
}

export function collisionWitness(): number {
  return visitNode(opaque, 1);
}
`;

describe("#1058 interface array callback coercion", () => {
  it("keeps a registered visitNode return ABI across a same-named generic specialization", async () => {
    const result = await compileMulti(
      {
        "issue-1058-visit-node-return-carrier.ts": VISIT_NODE_RETURN_CARRIER_SOURCE,
        "visit-node-collision.ts": VISIT_NODE_COLLISION_SOURCE,
      },
      "issue-1058-visit-node-return-carrier.ts",
      {
        target: "standalone",
      },
    );
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    let validationError: unknown;
    try {
      new WebAssembly.Module(result.binary);
    } catch (error) {
      validationError = error;
    }
    expect(validationError).toBeUndefined();

    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject ?? {});
    const exports = instance.exports as unknown as { test(): number };
    expect(exports.test()).toBe(711);
  });
});

describe("#1058 interface array callback coercion", () => {
  itAnswersAsNode([
    [
      "source",
      `interface Node {
  kind: number;
  flags: number;
  parent: Node | null;
}

interface Tag extends Node {
  kind: number;
  parent: Tag | null;
  name: number;
}

function isTag(node: Node | null): node is Tag {
  if (node === null) return false;
  node.flags += 1;
  return node.kind === 1;
}

export function test(): number {
  const first: Tag = { kind: 1, flags: 4, parent: null, name: 9 };
  const tags: Tag[] = [first, null as any, { kind: 2, flags: 7, parent: first, name: 8 }];
  const selected = tags.filter(isTag);
  return selected.length * 100 + first.flags * 10 + selected[0].name;
}`,
      { test: [] },
    ],
    [
      "structural fallback",
      `interface Base {
  kind: number;
  flags: number;
}

interface Extra {
  code: number;
}

interface MultiTag extends Base, Extra {
  name: number;
}

function isMultiTag(node: Base): node is MultiTag {
  return node.kind === 1;
}

function baseScore(node: Base | null): number {
  return node === null ? -1 : node.kind * 10 + node.flags;
}

export function testProjection(): number {
  const value: MultiTag = { kind: 1, flags: 4, code: 3, name: 9 };
  return baseScore(value) * 100 + baseScore(null);
}

export function testArrayFields(): number {
  const values: MultiTag[] = [{ kind: 1, flags: 4, code: 3, name: 9 }];
  return values[0].kind * 10 + values[0].flags;
}

export function test(): number {
  const values: MultiTag[] = [
    { kind: 1, flags: 4, code: 3, name: 9 },
    { kind: 2, flags: 7, code: 8, name: 6 },
  ];
  const selected = values.filter(isMultiTag);
  return selected.length;
}`,
      { testProjection: [], testArrayFields: [], test: [] },
    ],
    [
      "sealed parent dynamic read",
      `interface NodeLike {
  kind: number;
  flags: number;
}

interface JSDocContainerLike extends NodeLike {
  _brand: any;
  docs?: number[];
}

function mutateBase(node: NodeLike): number {
  node.flags += 1;
  return node.flags;
}

function readDerivedThroughBase(node: NodeLike & { docs?: number[] }): number {
  return node.docs ? node.docs.length : 0;
}

export function test(): number {
  const child: JSDocContainerLike = { kind: 1, flags: 4, _brand: 0, docs: [7, 8] };
  const plain: NodeLike = { kind: 0, flags: 8 };
  const after = mutateBase(child);
  return (
    readDerivedThroughBase(child) * 1000 +
    readDerivedThroughBase(plain as NodeLike & { docs?: number[] }) * 100 +
    child.flags * 10 +
    after
  );
}`,
      { test: [] },
    ],
    [
      "sealed parent logical assignment",
      `interface NodeLike {
  kind: number;
  flags: number;
}

interface JSDocContainerLike extends NodeLike {
  _brand: any;
  docs?: number[];
  score: number;
}

interface DocA extends JSDocContainerLike {
  a: number;
}

interface DocB extends JSDocContainerLike {
  b: number;
}

type HasDocs = DocA | DocB;

function canHaveDocs(node: NodeLike): node is HasDocs {
  return node.kind === 1 || node.kind === 2;
}

function cache(node: NodeLike): number {
  if (!canHaveDocs(node)) return -1;
  return (node.docs ??= [9]).length;
}

function bumpScore(node: NodeLike): number {
  if (!canHaveDocs(node)) return -1;
  return (node.score += 2);
}

function concreteLength(node: DocB): number {
  return node.docs ? node.docs.length : -1;
}

function concreteSet(node: DocB): number {
  node.docs = [1, 2, 3];
  return node.docs.length;
}

export function test(): number {
  const a: DocA = { kind: 1, flags: 4, _brand: 0, docs: [7, 8], score: 3, a: 9 };
  const b: DocB = { kind: 2, flags: 5, _brand: 0, score: 4, b: 6 };
  const existing = cache(a);
  const initialized = cache(b);
  const direct = concreteLength(b);
  const replaced = concreteSet(b);
  const dynamicAfter = cache(b);
  return existing * 10000 + initialized * 1000 + direct * 100 + replaced * 10 + dynamicAfter;
}

export function testCompound(): number {
  const b: DocB = { kind: 2, flags: 5, _brand: 0, score: 4, b: 6 };
  return bumpScore(b) * 10 + b.score;
}`,
      { test: [], testCompound: [] },
    ],
    [
      "sealed parent computed literal",
      `interface NodeLike {
  kind: number;
}

interface ChildLike extends NodeLike {
  _brand: any;
}

function readExtra(node: NodeLike & { extra: number }): number {
  return node.extra;
}

export function test(): number {
  const key = "extra";
  const node: NodeLike = { kind: 1, [key]: 9 } as NodeLike;
  return node.kind * 10 + readExtra(node as NodeLike & { extra: number });
}`,
      { test: [] },
    ],
    [
      "sealed parent optional chain",
      `interface NodeLike {
  kind: number;
}

interface CacheLike {
  values?: number[];
}

interface JSDocContainerLike extends NodeLike {
  _brand: any;
  docs?: CacheLike;
}

function readCache(node: NodeLike & { docs?: CacheLike }): number {
  const values = node.docs?.values;
  return values ? values.length : 0;
}

export function test(): number {
  const present: JSDocContainerLike = { kind: 1, _brand: 0, docs: { values: [7, 8] } };
  const absent: NodeLike = { kind: 2 };
  return readCache(present) * 10 + readCache(absent as NodeLike & { docs?: CacheLike });
}`,
      { test: [] },
    ],
    [
      "assertion erased compound",
      `interface NodeLike {
  readonly pos: number;
  readonly end: number;
  readonly kind: number;
  readonly flags: number;
  readonly parent: NodeLike | null;
}

interface NodeContainerLike extends NodeLike {
  _brand: any;
}

type Mutable<T> = { -readonly [P in keyof T]: T[P] };

function observeMutable(node: Mutable<NodeLike>): number {
  return node.pos + node.end + node.kind + node.flags + (node.parent ? 1 : 0);
}

function aggregateChildData(node: NodeLike): void {
  if (!(node.flags & 2)) {
    if ((node.flags & 1) !== 0) {
      (node as Mutable<NodeLike>).flags |= 4;
    }
    (node as Mutable<NodeLike>).flags |= 2;
  }
}

export function test(): number {
  const node: NodeContainerLike = { pos: 0, end: 1, kind: 9, flags: 1, parent: null, _brand: 0 };
  const before = observeMutable(node);
  aggregateChildData(node);
  return before * 100 + node.flags * 10 + node.kind;
}`,
      { test: [] },
    ],
    [
      "visit node collision",
      `function visitNode<T>(cbNode: (value: number) => T, value: number): T {
  return cbNode(value);
}

function opaque(value: number): any {
  return value;
}

export function collisionWitness(): number {
  return visitNode(opaque, 1);
}`,
      { collisionWitness: [] },
    ],
    [
      "scan number fragment capture",
      `function createScanner(textInitial: string, start?: number): number {
  var text = textInitial;
  var pos: number;
  var end: number;

  setText(text, start);

  function charCodeUnchecked(index: number): number {
    return text.charCodeAt(index);
  }

  function scanNumberFragment(): string {
    let start = pos;
    let result = "";
    while (pos < text.length) {
      const ch = charCodeUnchecked(pos);
      if (ch === 95) {
        result += text.substring(start, pos);
        pos++;
        start = pos;
        continue;
      }
      pos++;
    }
    return result + text.substring(start, pos);
  }

  function scanNumber(): string {
    let start = pos;
    let mainFragment = scanNumberFragment();
    let end = pos;
    let result: string;
    if (mainFragment) {
      result = mainFragment;
    } else {
      result = text.substring(start, end);
    }
    return result;
  }

  function setText(newText: string, start: number | undefined): void {
    text = newText || "";
    pos = start || 0;
    end = text.length;
  }

  return scanNumber().length + (end === pos ? 0 : 100);
}

export function test(): number {
  return createScanner("12_34", 0);
}

export function testForwarding(): number {
  var start = 10;

  function bumpOuterStart(): number {
    start += 1;
    return start;
  }

  function scanNumber(): number {
    let start = 2;
    return bumpOuterStart() * 10 + start;
  }

  return scanNumber();
}

export function testParameterForwarding(): number {
  var start = 10;

  function bumpOuterStart(): number {
    start += 1;
    return start;
  }

  function scanNumber(start: number): number {
    return bumpOuterStart() * 10 + start;
  }

  return scanNumber(2);
}

export function testValueForwarding(): number {
  var start = 10;

  function bumpOuterStart(): number {
    start += 1;
    return start;
  }

  function scanNumber(): number {
    let start = 2;
    const bump = bumpOuterStart;
    return bump() * 10 + start;
  }

  return scanNumber();
}

export function testDefaultEnvironment(): number {
  var start = 1;

  function bumpOuterStart(): number {
    start += 10;
    return start;
  }

  function scanNumber(initial = start): number {
    let start = 2;
    return initial * 100 + bumpOuterStart() * 10 + start;
  }

  return scanNumber();
}`,
      {
        test: [],
        testForwarding: [],
        testParameterForwarding: [],
        testValueForwarding: [],
        testDefaultEnvironment: [],
      },
    ],
    [
      "constructor type node conditional",
      `interface ConstructorNodeLike {
  kind: number;
}

function fail(message: string): never {
  throw message;
}

function createFactory(base: number): number {
  function createConstructorTypeNode1(
    modifiers: number | undefined,
    typeParameters: number,
    parameters: number,
    type: number,
  ): ConstructorNodeLike {
    return { kind: base + (modifiers || 0) + typeParameters + parameters + type };
  }

  function createConstructorTypeNode2(
    typeParameters: number,
    parameters: number,
    type: number,
  ): ConstructorNodeLike {
    return createConstructorTypeNode1(undefined, typeParameters, parameters, type);
  }

  function createConstructorTypeNode(
    ...args: Parameters<typeof createConstructorTypeNode1 | typeof createConstructorTypeNode2>
  ): any {
    return args.length === 4
      ? createConstructorTypeNode1(...args)
      : args.length === 3
        ? createConstructorTypeNode2(...args)
        : fail("Incorrect number of arguments specified.");
  }

  return createConstructorTypeNode1(1, 2, 3, 4).kind * 10 + createConstructorTypeNode2(5, 6, 7).kind;
}

export function test(): number {
  return createFactory(0);
}`,
      { test: [] },
    ],
  ]);
});
