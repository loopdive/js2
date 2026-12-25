var t = 2n ** 80n;
var out = "";
if (typeof t === "bigint") out = `${t}` + [t][0] + (t ? t : 0);
var k;
k = t;
out += k;
