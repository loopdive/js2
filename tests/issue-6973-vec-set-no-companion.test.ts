// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
Object.defineProperty(Object.prototype, "inheritsFrom", { value: function () { return 1; }, configurable: true });
export function t_dense_overwrite(): number {
       const a: any = [1, 2, 3];
       for (let i = 0; i < a.length; i++) a[i] = a[i] * 10;
       return a[0] + a[1] + a[2] + a.length;
     }
function Coll(this: any) { this.elms = new Array(); }
     Coll.prototype.add = function (this: any, e: any) { this.elms.push(e); };
     Coll.prototype.remove = function (this: any, elm: any) {
       var index = 0, skipped = 0;
       for (var i = 0; i < this.elms.length; i++) {
         var value = this.elms[i];
         if (value != elm) { this.elms[index] = value; index++; } else { skipped++; }
       }
       for (var j = 0; j < skipped; j++) this.elms.pop();
     };
     export function t_remove_pattern(): number {
       const c: any = new (Coll as any)();
       c.add(1); c.add(2); c.add(3); c.add(2); c.add(5);
       c.remove(2);
       return c.elms.length * 1000 + c.elms[0] * 100 + c.elms[1] * 10 + c.elms[2];
     }
export function t_frozen_refuses(): number {
       const a: any = [1, 2];
       Object.freeze(a);
       let r = 0;
       try { a[0] = 9; } catch (e) { r = 100; }
       return r + a[0];
     }
export function t_nonwritable_element(): number {
       const a: any = [1, 2];
       Object.defineProperty(a, "0", { value: 4, writable: false });
       let r = 0;
       try { a[0] = 9; } catch (e) { r = 100; }
       a[1] = 8;
       return r + a[0] * 10 + a[1];
     }
export function t_accessor_element(): number {
       const a: any = [1, 2];
       let seen = 0;
       Object.defineProperty(a, "1", { get: function () { return 7; }, set: function (v: any) { seen = v; }, configurable: true });
       a[1] = 5;
       return seen * 10 + a[1];
     }
export function t_descriptor_after_write(): number {
       const a: any = [1, 2];
       a[1] = 6;
       const d: any = Object.getOwnPropertyDescriptor(a, "1");
       return d.value * 1000 + (d.writable ? 100 : 0) + (d.enumerable ? 10 : 0) + (d.configurable ? 1 : 0);
     }
export function t_string_key_write(): number {
       const a: any = [1, 2, 3];
       const k: any = "2";
       a[k] = 30;
       a["01"] = 99;
       return a[2] + a.length * 100 + (a["01"] === 99 ? 1000 : 0);
     }
`,
  `
const __o: any = {}; Object.defineProperty(__o, "k", { value: 1 });
export function t_dense_overwrite(): number {
       const a: any = [1, 2, 3];
       for (let i = 0; i < a.length; i++) a[i] = a[i] * 10;
       return a[0] + a[1] + a[2] + a.length;
     }
function Coll(this: any) { this.elms = new Array(); }
     Coll.prototype.add = function (this: any, e: any) { this.elms.push(e); };
     Coll.prototype.remove = function (this: any, elm: any) {
       var index = 0, skipped = 0;
       for (var i = 0; i < this.elms.length; i++) {
         var value = this.elms[i];
         if (value != elm) { this.elms[index] = value; index++; } else { skipped++; }
       }
       for (var j = 0; j < skipped; j++) this.elms.pop();
     };
     export function t_remove_pattern(): number {
       const c: any = new (Coll as any)();
       c.add(1); c.add(2); c.add(3); c.add(2); c.add(5);
       c.remove(2);
       return c.elms.length * 1000 + c.elms[0] * 100 + c.elms[1] * 10 + c.elms[2];
     }
export function t_frozen_refuses(): number {
       const a: any = [1, 2];
       Object.freeze(a);
       let r = 0;
       try { a[0] = 9; } catch (e) { r = 100; }
       return r + a[0];
     }
export function t_nonwritable_element(): number {
       const a: any = [1, 2];
       Object.defineProperty(a, "0", { value: 4, writable: false });
       let r = 0;
       try { a[0] = 9; } catch (e) { r = 100; }
       a[1] = 8;
       return r + a[0] * 10 + a[1];
     }
export function t_accessor_element(): number {
       const a: any = [1, 2];
       let seen = 0;
       Object.defineProperty(a, "1", { get: function () { return 7; }, set: function (v: any) { seen = v; }, configurable: true });
       a[1] = 5;
       return seen * 10 + a[1];
     }
export function t_descriptor_after_write(): number {
       const a: any = [1, 2];
       a[1] = 6;
       const d: any = Object.getOwnPropertyDescriptor(a, "1");
       return d.value * 1000 + (d.writable ? 100 : 0) + (d.enumerable ? 10 : 0) + (d.configurable ? 1 : 0);
     }
export function t_string_key_write(): number {
       const a: any = [1, 2, 3];
       const k: any = "2";
       a[k] = 30;
       a["01"] = 99;
       return a[2] + a.length * 100 + (a["01"] === 99 ? 1000 : 0);
     }
`,
  `
Object.defineProperty(Object.prototype, "inheritsFrom", { value: function () { return 1; }, configurable: true });
export function t_many(): number {
             let sum = 0;
             for (let n = 0; n < 200; n++) {
               const a: any = new Array();
               a.push(n); a.push(1);
               a[0] = a[1];
               sum += a[0];
             }
             return sum;
           }
`,
  `
const __o: any = {}; Object.defineProperty(__o, "k", { value: 1 });
export function t_many(): number {
             let sum = 0;
             for (let n = 0; n < 200; n++) {
               const a: any = new Array();
               a.push(n); a.push(1);
               a[0] = a[1];
               sum += a[0];
             }
             return sum;
           }
`,
];

describe("#6973 stage 2: overwriting a present array element is a plain store", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
