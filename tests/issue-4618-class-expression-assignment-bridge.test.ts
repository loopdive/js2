// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4618: an assignment-position class expression must cross the JS-host
// boundary as the same constructible class object used by JSX element.type.

import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4618 assignment-position class expression host bridge", () => {
  itAnswersAsNode([
    [
      "is constructible and preserves the inherited class marker",
      `   const React: any = { Component: (globalThis as any).__hostBase4618 };
   export function send(): number {
     let Inner: any; Inner = class extends React.Component { 
 
 
 
 render(): string {
   return "rendered:" + String((this as any).props.name);
 }
};
     (globalThis as any).__captureAssignedClass4618(Inner);
     return 1;
   }`,
      {},
    ],
    [
      "runs an implicit compiled parent constructor with the derived receiver",
      `   function Base(props: any) { (this as any).props = props; }
          Base.prototype.isReactComponent = {};
          const React: any = { Component: Base };
   export function send(): number {
     let Inner: any; Inner = class extends React.Component { 
 
 
 
 render(): string {
   return "rendered:" + String((this as any).props.name);
 }
};
     (globalThis as any).__captureAssignedClass4618(Inner);
     return 1;
   }`,
      {},
    ],
    [
      "runs an explicit super call against a runtime parent at the source position",
      `   const React: any = { Component: (globalThis as any).__hostBase4618 };
   export function send(): number {
     let Inner: any; Inner = class extends React.Component { 
 
 
 state: any;
        constructor(props: any) { super(props); this.state = { name: this.props.name }; }
 render(): string {
   return "rendered:" + String((this as any).props.name);
 }
};
     (globalThis as any).__captureAssignedClass4618(Inner);
     return 1;
   }`,
      {},
    ],
    [
      "runs an explicit super call against a compiled function parent",
      `   function Base(props: any) { (this as any).props = props; }
          Base.prototype.isReactComponent = {};
          const React: any = { Component: Base };
   export function send(): number {
     let Inner: any; Inner = class extends React.Component { 
 
 
 state: any;
        constructor(props: any) { super(props); this.state = { name: this.props.name }; }
 render(): string {
   return "rendered:" + String((this as any).props.name);
 }
};
     (globalThis as any).__captureAssignedClass4618(Inner);
     return 1;
   }`,
      {},
    ],
    [
      "exposes an assigned class static method on its canonical host class",
      `   const React: any = { Component: (globalThis as any).__hostBase4618 };
   export function send(): number {
     let Inner: any; Inner = class extends React.Component { 
 static derive(props: any, state: any): string { return props.foo + ":" + state.bar; }
        static deriveObject(props: any, state: any): any {
          return { value: props.foo + ":" + state.bar };
        }
 
 
 render(): string {
   return "rendered:" + String((this as any).props.name);
 }
};
     (globalThis as any).__captureAssignedClass4618(Inner);
     return 1;
   }`,
      {},
    ],
    [
      "lets a host framework call a compiled static method during construction",
      `   const React: any = { Component: (globalThis as any).__hostBase4618 };
   export function send(): number {
     let Inner: any; Inner = class extends React.Component { 
 
 state: any = {};
        static getDerivedStateFromProps(props: any, _state: any): any {
          return { value: props.value + ":derived" };
        }
 
 render(): string {
   return (globalThis as any).__react4618Static.createElement("div", { className: String((this as any).state.value) });
 }
};
     (globalThis as any).__captureAssignedClass4618(Inner);
     return 1;
   }`,
      {},
    ],
    [
      "lets a host framework call a compiled static method with a compiled function parent",
      `   function Base(props: any) { (this as any).props = props; }
          Base.prototype.isReactComponent = {};
          const React: any = { Component: Base };
   export function send(): number {
     let Inner: any; Inner = class extends React.Component { 
 
 state: any = {};
        static getDerivedStateFromProps(props: any, _state: any): any {
          return { value: props.value + ":derived" };
        }
 
 render(): string {
   return (globalThis as any).__react4618Static.createElement("div", { className: String((this as any).state.value) });
 }
};
     (globalThis as any).__captureAssignedClass4618(Inner);
     return 1;
   }`,
      {},
    ],
    [
      "lets a host framework call a static method on a declared class",
      `   function Base(props: any) { (this as any).props = props; }
          Base.prototype.isReactComponent = {};
          const React: any = { Component: Base };
   export function send(): number {
     class Inner extends React.Component { 
 
 state: any = {};
        static getDerivedStateFromProps(props: any, _state: any): any {
          return { value: props.value + ":derived" };
        }
 
 render(): string {
   return (globalThis as any).__react4618Static.createElement("div", { className: String((this as any).state.value) });
 }
}
     (globalThis as any).__captureAssignedClass4618(Inner);
     return 1;
   }`,
      {},
    ],
    [
      "renders a nested assigned class returned from another compiled class",
      `const React: any = (globalThis as any).__react4618;
let Inner: any;
export function send(): number {
  Inner = class extends React.Component {
    render(): any { return React.createElement("div", { className: this.props.name }); }
  };
  class Foo extends React.Component {
    render(): any { return React.createElement(Inner, { name: this.props.bar }); }
  }
  (globalThis as any).__captureNestedClass4618(Foo);
  return 1;
}`,
      {},
    ],
    [
      "renders a nested assigned class through an in-Wasm run helper",
      `export function send(): number {
  const HostReact: any = (globalThis as any).__react4618;
  var reactExports: any = {};
  reactExports.Component = HostReact.Component;
  function ReactElement(type, key, props): any {
    return { $$typeof: Symbol.for("react.transitional.element"), type, key, ref: null, props };
  }
  var hasOwnProperty: any = Object.prototype.hasOwnProperty;
  reactExports.createElement = function(type, config, children): any {
    var propName, props: any = {}, key: any = null;
    if (config != null)
      for (propName in (config.key !== undefined && (key = "" + config.key), config))
        hasOwnProperty.call(config, propName) &&
          "key" !== propName &&
          "__self" !== propName &&
          "__source" !== propName &&
          (props[propName] = config[propName]);
    var childrenLength = arguments.length - 2;
    if (childrenLength === 1) props.children = children;
    else if (childrenLength > 1) {
      for (var childArray = Array(childrenLength), i = 0; i < childrenLength; i++)
        childArray[i] = arguments[i + 2];
      props.children = childArray;
    }
    if (type && type.defaultProps)
      for (propName in ((childrenLength = type.defaultProps), childrenLength))
        props[propName] === undefined && (props[propName] = childrenLength[propName]);
    return ReactElement(type, key, props);
  };
  let React;
  let ReactDOM;
  let ReactDOMClient;
  React = reactExports;
  ReactDOM = (globalThis as any).__reactDom4618;
  ReactDOMClient = (globalThis as any).__reactDomClient4618;
  const container: any = document.createElement("div");
  const root: any = ReactDOMClient.createRoot(container);
  let Inner: any;
  function runTest(element): void {
    ReactDOM.flushSync(() => root.render(element));
    (globalThis as any).__captureRendered4618(container.firstChild === null ? "NULL" : container.firstChild.className);
  }
  Inner = class extends React.Component {
    render(): any { return React.createElement("div", { className: this.props.name }); }
  };
  class Foo extends React.Component {
    render(): any { return React.createElement(Inner, { name: this.props.bar }); }
  }
  runTest(React.createElement(Foo, { bar: "foo" }));
  runTest(React.createElement(Foo, { bar: "bar" }));
  ReactDOM.flushSync(() => root.unmount());
  return 1;
}`,
      {},
    ],
  ]);
});
