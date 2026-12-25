var r: any = /b/;
r.exec = function () {
  return {
    length: { valueOf: () => 2 },
    index: { valueOf: () => 1 },
    0: { toString: () => "b" },
    1: { toString: () => "Q" },
  };
};
var out = r[Symbol.replace]("abc", "[$1]");
class S {
  exec(s: string) {
    return null;
  }
}
out += /,/[Symbol.split]("a,b").length;
