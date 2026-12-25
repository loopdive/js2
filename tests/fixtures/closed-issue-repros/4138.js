var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function bench() {
  var root = { type: "A", kids: [{ type: "B" }, { type: "C" }] };
  var stack = [root];
  var n = 0;
  while (stack.length > 0) {
    var node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (typeof node.type === "string") n = n + 1;
    for (var k in node) {
      var v = node[k];
      if (v !== null && typeof v === "object") stack.push(v);
    }
  }
  return n;
}
log(bench());
