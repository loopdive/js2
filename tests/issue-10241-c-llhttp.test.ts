// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileC } from "../src/compiler/c-program.js";

function build(text: string, second?: string) {
  const binary = compileC(
    { name: "main.c", text },
    { exports: ["run"], units: second ? [{ name: "other.c", text: second }] : [] },
  );
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  (exports._start as CallableFunction)();
  return exports.run as (n: number) => number;
}

it("jumps between switch labels, out of loops and past unreachable code", () => {
  const run = build(`
 int run(int n){
   int x=0;
   switch(n){
     case 1: a: x+=1; if(x<5) goto b; break;
     case 2: b: x+=2; goto a;
     default: goto end;
   }
   for(int i=0;i<4;i++){ if(i==1) continue; if(i==3) goto end; x+=10; }
   x=999;
   end: return x;
 }`);
  expect([run(0), run(1), run(2)]).toEqual([0, 27, 26]);
});
it("enters an inner scope without running its initializer and preserves loop control", () => {
  const run = build(`
 int run(int n) {
   int x=0, i=0;
   goto enter;
   while(i<4) {
     x+=10;
     if(i==2){x++; enter: i++; continue;}
     if(i==3)break;
     i++;
   }
   return x*10+i;
 }`);
  expect(run(0)).toBe(313);
});
it("keeps different aggregate results live across recursion and nested calls", () => {
  const run = build(`
 typedef struct {int a; long long b;} Pair;
 Pair make(int n) {
   Pair x={n,n*2};
   if(n<0) return make(-n);
   return x;
 }
 int sum(Pair x, Pair y) { return x.a*100+x.b*10+y.a+y.b; }
 int run(int n){
   Pair p=make(n);
   p=make(p.a+1);
   return sum(make(-n),make(n+2))+p.b+make(n+4).a;
 }`);
  expect(run(3)).toBe(390);
});
it("dispatches callbacks in static tables, fields, variables and a second unit", () => {
  const run = build(
    `
 typedef int (*Callback)(int);
 int add(int);
 int twice(int n){return n*2;}
 static Callback choices[]={add, &twice};
 struct Ops {Callback f;};
 int run(int n){
   struct Ops ops={choices[n&1]};
   Callback f=ops.f;
   return f(n)+(*ops.f)(n)+choices[! (n&1)](n)+(add==&add);
 }`,
    "int add(int n){return n+1;}",
  );
  expect([run(4), run(5)]).toEqual([19, 27]);
});
it("uses the same struct result convention for a callback passed through void*", () => {
  const run = build(`
 typedef struct {int n;} S;
 typedef S (*Factory)(int);
 S make(int v){ S s={v}; return s; }
 S call(void* p,int n){return ((Factory)p)(n+1);}
 int run(int n){return call(make,n).n;}`);
  expect(run(41)).toBe(42);
});
it("handles callbacks with void and floating point results and traps on null", () => {
  const run = build(`
 static int v;
 void set(int x){v=x;}
 double half(double x){return x/2;}
 int run(int n){
   void (*f)(int)=n?set:0;
   double (*g)(double)=half;
   f(n); return g(v)+v;
 }`);
  expect(run(6)).toBe(9);
  expect(() => run(0)).toThrow(WebAssembly.RuntimeError);
});
it("rejects duplicate labels within the same function", () => {
  expect(() => build("int run(int n){a:n++; a:return n;}")).toThrow(/duplicate label a/);
});
it("takes the address of a file-local callback in the unit that owns the initializer", () => {
  const run = build(
    `
 static int f(int n){return n+1;}
 extern int (*handler)(int);
 int run(int n){return f(n)+handler(n);}`,
    "static int f(int n){return n*2;} int (*handler)(int)=f;",
  );
  expect(run(5)).toBe(16);
});
it("calls a variadic function through a pointer and respects local shadowing", () => {
  const run = build(`
 #include <stdarg.h>
 int plus(int n,...){ va_list ap; va_start(ap,n); return n+va_arg(ap,int); }
 int alternate(int n,...){return n-1;}
 int run(int n){
   int (*alternate)(int,...)=plus;
   return alternate(n,12);
 }`);
  expect(run(30)).toBe(42);
});
it("skips a declaration but keeps its storage accessible, including backwards jumps", () => {
  const run = build(`
 int run(int n) {
   int x=1;
   goto enter;
   int y=++x;
   enter: y=n;
   again: if(--y>0) goto again;
   return x+y;
 }`);
  expect(run(3)).toBe(1);
});
it("rejects a callback hidden in a different translation unit", () => {
  expect(() => build("int cb(int); int run(int n){return cb(n);}", "static int cb(int n){return n;}")).toThrow(/cb/);
});
