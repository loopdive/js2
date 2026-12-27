function f(a, b) {}
var out = "" + ("length" in f) + ("name" in f) + ("message" in new Error("x")) + ("message" in Error.prototype);
