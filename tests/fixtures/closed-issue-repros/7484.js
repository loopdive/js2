"use strict";
class C {
  constructor() {
    this.v = 1;
  }
  m() {
    return this.v;
  }
}
var m = new C().m;
var out = "";
try {
  m();
  out = "n";
} catch (e) {
  out += e instanceof TypeError;
}
