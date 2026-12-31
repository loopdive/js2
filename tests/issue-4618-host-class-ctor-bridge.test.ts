// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4618 host-side [[Construct]] on compiled classes", () => {
  itAnswersAsNode([
    [
      "top-level F.prototype.m = … writes execute at module init",
      `function Base(this: any) {}
Base.prototype.mark = 42;
export function send(): any { (globalThis as any).__grab4618t((Base as any).prototype); return 1; }`,
      {},
    ],
    [
      "2-method class: the singleton read survives mid-init string interning",
      `function Base(this: any, props: any) { (this as any).props = props; }
export function send(): any {
  class Foo extends Base {
    marker: string;
    constructor(props: any) { super(props); this.marker = "m2"; }
    getName(): any { return "n:" + String(this.marker); }
    render(): any { return "r:" + String(this.marker); }
  }
  (globalThis as any).__grab4618t(Foo);
  return 1;
}`,
      {},
    ],
    [
      "react shape: dynamic-parent class is constructible with chained detection marker",
      `function Base(this: any, props: any) { (this as any).props = props; }
Base.prototype.isReactComponent = {};
const NS: any = { Component: Base };
export function send(): any {
  class Foo extends NS.Component {
    marker: string;
    constructor(props: any) { super(props); this.marker = "made"; }
    render(): any { return "rendered:" + String((this as any).marker); }
  }
  (globalThis as any).__grab4618t(Foo);
  return 1;
}`,
      {},
    ],
  ]);
});
