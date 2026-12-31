def squares(n):
    out = []
    for i in range(n):
        out.append(i % 7)
    return out
def names():
    out = []
    for w in "a b c".split():
        if out and out[-1] == w: continue
        out.append(w)
    return out
def count(text):
    counts = {}
    for word in text.split():
        if word in counts:
            counts[word] += 1
        else:
            counts[word] = 1
    return counts
def group(words):
    d = {}
    for w in words:
        if len(w) not in d: d[len(w)] = []
        d[len(w)].append(w)
    return d
def grid(n):
    g = [[] for _ in range(n)]
    g[1].append((1, "a"))
    return g
def fill(xs, v): xs.append(v)
def user():
    a = []; b = []
    fill(a, 1.5); fill(b, "x")
    return a, b
def never(): 
    e = []
    return e
def mixed(): 
    e = []
    e.append(1); e.append("a"); e.append(0.5)
    return e
log = []
def add(x): log.append(x)
def bfs(g, s):
    seen = {s}; queue = [s]; order = []
    while queue:
        u = queue.pop(0)
        order.append(u)
        for v in g[u]:
            if v not in seen:
                seen.add(v); queue.append(v)
    return order
def uniq(xs):
    s = set(); r = []
    for x in xs:
        if x not in s:
            s.add(x); r.append(x)
    return r
class Stack:
    def __init__(self):
        self.items = []
    def push(self, x: int) -> None:
        self.items.append(x)
    def pop(self) -> int:
        return self.items.pop()
print(squares(5), names(), count("a b a"), group(["a", "bb", "cc"]), grid(2), user(), never(), mixed())
add(1); add(2); print(log)
print(bfs({0: [1, 2], 1: [2], 2: [0]}, 0), uniq([1, 2, 1]), uniq(["a", "a"]))
s = Stack(); s.push(3); s.push(4); print(s.pop(), s.items)
