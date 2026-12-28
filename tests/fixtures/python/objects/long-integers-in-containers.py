def count(words):
    counts = {}
    for w in words:
        counts[w] = counts.get(w, 0) + 1
    return counts
print(count("a b a c a b".split()))
def fact(n):
    table = [1]
    for i in range(1, n + 1):
        table.append(table[-1] * i)
    return table
t = fact(30)
print(t, t[30] // t[28], sum(t), max(t))
def grid(n, m):
    g = [[0] * m for _ in range(n)]
    for i in range(n):
        for j in range(m):
            g[i][j] = i * j * 10 ** 15 + (g[i-1][j] if i else 1)
    return g
print(grid(3, 4))
cache = {}
def fib(n):
    if n < 2: return n
    if n in cache: return cache[n]
    r = fib(n-1) + fib(n-2)
    cache[n] = r
    return r
print(fib(120))
def keys(n):
    s = set()
    x = n
    while len(s) < 30:
        x = x * 7 + 1
        s.add(x)
    return sorted(s), x in s, x + 1 in s
print(keys(3))
def groups(xs):
    d = {}
    for x in xs:
        d.setdefault(x % 3, []).append(x * x)
    return d
print(groups([1,2,3,4,5,6]))
def f(n):
    t = [(1, 2)]
    t.append((n * n, 3))
    t.append((2, n ** 60))
    d = {(1, 2): 3}
    d[(n, n * 5)] = n * 4
    d[(1, 2)] = n * 2 ** 60
    q = [1, 2]
    return sorted(t), max(t), d, (n * 5, 1) in t, (1, 2) in d, q + [n * 3], [n * 3] + q, q < [n * 3], [1, 2] < [1, 2, n], [1, 2] <= [1, 2], [n] > [1, 5], [(1, 2), (n * 7, 3)]
print(f(3))
def g(n):
    if n > 5: return n * 2, 1
    return 1, 2
a, b = g(3); print(a, b, g(3), g(10 ** 16))
rows = [[3, 1], [1, 5], [1, 2]]
rows.sort(); print(rows, sorted(rows, reverse=True), max(rows), ["b", "a"] < ["b"])
import heapq
def dij(g, s):
    dist = {s: 0}
    q = [(0, s)]
    while q:
        d, x = heapq.heappop(q)
        if d > dist.get(x, 10 ** 9): continue
        for y, w in g[x]:
            nd = d + w
            if nd < dist.get(y, 10 ** 9):
                dist[y] = nd
                heapq.heappush(q, (nd, y))
    return dist
print(dij({"a": [("b", 1), ("c", 4)], "b": [("c", 2)], "c": []}, "a"))
def folded(v: list[int]):
    z = 0
    for x in v: z = z * 3 + x
    return z
def last(a, b):
    ys = [a, 2]
    b = folded(ys)
    b = ((7 * b) * max(ys))
    return b
print(last(-3, 1))
