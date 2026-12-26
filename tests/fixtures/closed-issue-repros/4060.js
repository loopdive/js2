var out = "";
function f() {
  "use strict";
  undeclaredX = 5;
}
try {
  f();
  out += "n";
} catch (e) {
  out += e instanceof ReferenceError;
}
