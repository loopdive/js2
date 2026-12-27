// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("dynamic descriptor bags (standalone)", () => {
  itAnswersAsNode([
    [
      "matches Node on every descriptor-bag shape",
      `export function t_overlay_data(): number {
const obj: any = {};
     const props: any = [];
     Object.defineProperty(props, "prop", { value: { value: 8 }, enumerable: true });
     Object.defineProperties(obj, props);
     return obj.prop;
}
export function t_overlay_getter_runs(): number {
let ran = 0;
     const obj: any = {};
     const props: any = [];
     Object.defineProperty(props, "prop", {
       get: function () { ran = 1; return { value: 5 }; },
       enumerable: true,
     });
     Object.defineProperties(obj, props);
     return ran * 100 + obj.prop;
}
export function t_bag_data(): number {
const obj: any = {};
     const props: any = [];
     props.prop = { value: 9 };
     Object.defineProperties(obj, props);
     return obj.prop;
}
export function t_bag_accessor(): number {
let data = 0;
     const obj: any = {};
     const props: any = [];
     props.prop = { set: function (v: any) { data = v; } };
     Object.defineProperties(obj, props);
     obj.prop = 7;
     return data;
}
export function t_union_of_both_stores(): number {
const obj: any = {};
     const props: any = [];
     props.a = { value: 1 };
     Object.defineProperty(props, "b", { value: { value: 2 }, enumerable: true });
     Object.defineProperties(obj, props);
     return obj.a + obj.b;
}
export function t_arguments_props(): number {
const obj: any = {};
     let arg: any;
     (function fun() { arg = arguments; }());
     Object.defineProperty(arg, "prop", { value: { value: 17 }, enumerable: true });
     Object.defineProperties(obj, arg);
     return obj.prop;
}
export function t_nonenumerable_props_entry_skipped(): number {
const obj: any = {};
     const props: any = [];
     Object.defineProperty(props, "prop", { value: { value: 8 }, enumerable: false });
     Object.defineProperties(obj, props);
     return obj.hasOwnProperty("prop") ? 1 : 0;
}
export function t_create_with_vec_props(): number {
const props: any = [];
     props.prop = { value: 12, enumerable: true };
     const newObj: any = Object.create({}, props);
     return newObj.hasOwnProperty("prop") ? newObj.prop : -1;
}
export function t_primitive_props_returns_O(): number {
const obj: any = { "123": 100 };
     const obj1: any = Object.defineProperties(obj, (-12) as any);
     return obj1 === obj ? 1 : 0;
}
export function t_empty_string_props_returns_O(): number {
const obj: any = { "123": 100 };
     const obj1: any = Object.defineProperties(obj, "" as any);
     return obj1 === obj ? 1 : 0;
}
export function t_indexed_vec_props_refuses(): number {
const obj: any = {};
     const props: any = [{ value: 1 }];
     try {
Object.defineProperties(obj, props);
return 0;
} catch (e) {
return 1;
}
}
export function t_error_props_defines(): number {
const obj: any = {};
     const props: any = new Error("test");
     props.prop = { value: 16 };
     Object.defineProperties(obj, props);
     return obj.prop;
}
export function t_control_plain_object_props(): number {
const obj: any = {};
     Object.defineProperties(obj, { a: { value: 1 }, b: { value: 2 } });
     return obj.a + obj.b;
}
export function t_control_array_length_define(): number {
const a: any = [1, 2, 3];
     Object.defineProperties(a, { length: { value: 2 } });
     return a.length;
}
export function t_control_vec_receiver_index_define(): number {
const arr: any = [0];
     const props: any = {};
     Object.defineProperty(props, "0", {
       value: { value: 42, enumerable: true, configurable: true },
       enumerable: true,
     });
     Object.defineProperties(arr, props);
     return arr[0];
}`,
      {
        t_overlay_data: [],
        t_overlay_getter_runs: [],
        t_bag_data: [],
        t_bag_accessor: [],
        t_union_of_both_stores: [],
        t_arguments_props: [],
        t_nonenumerable_props_entry_skipped: [],
        t_create_with_vec_props: [],
        t_primitive_props_returns_O: [],
        t_empty_string_props_returns_O: [],
        t_indexed_vec_props_refuses: [],
        t_error_props_defines: [],
        t_control_plain_object_props: [],
        t_control_array_length_define: [],
        t_control_vec_receiver_index_define: [],
      },
    ],
  ]);
});
