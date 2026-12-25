"use strict";
var a = [1, 2];
Object.defineProperty(a, "length", { writable: false });
var out = "";
try {
  a.push(3);
  out += "n";
} catch (e) {
  out += e instanceof TypeError;
}
out += a.length + "" + Object.getOwnPropertyDescriptor(a, "length").writable;
