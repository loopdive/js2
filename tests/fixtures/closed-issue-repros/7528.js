var c = { a: 1 };
var e = new Error("x", { cause: c });
var out = "" + (e.cause === c) + ("cause" in new Error("y"));
