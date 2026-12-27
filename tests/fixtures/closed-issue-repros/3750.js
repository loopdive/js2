var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function parse(str) {
  const o = { name: "a" };
  const parts = str.split(";");
  for (let i = 0; i < parts.length; i++) {
    const kv = parts[i].split("=");
    switch (kv[0]) {
      case "path":
        o.path = kv[1];
        break;
      case "max":
        o.maxAge = Number(kv[1]);
        break;
    }
  }
  return o;
}
var r = parse("path=/x;max=7");
log(r.path, r.maxAge, JSON.stringify(r));
