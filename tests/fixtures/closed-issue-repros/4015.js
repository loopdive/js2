var o = { a: 1 };
Object.defineProperty(o, "a", { value: undefined });
var out = "" + o.a + typeof o.a;
