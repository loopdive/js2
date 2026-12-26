function f(b?: boolean) {
  return [b === undefined, b ?? "d", typeof b, String(b)].join();
}
class C {
  b?: boolean;
}
const o: { b?: boolean } = {};
var out = f(false) + f(true) + f() + typeof new C().b + (o.b === undefined) + ({ b: false } as { b?: boolean }).b;
