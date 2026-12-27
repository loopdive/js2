def fib(n, memo):
    known = memo.get(n)
    if known is not None: return known
    r = n if n < 2 else fib(n - 1, memo) + fib(n - 2, memo)
    memo[n] = r
    return r
print(fib(120, {}))
def g(d, k):
    v = d.get(k)
    print(v)
    if v is None: return 0
    print(v + 1, v == 5, d.get(k) == v)
    w = d.get(k) or 7
    return w
for i in range(4): print(g({1: 10**20, 2: 5, 3: 0}, i))
def h(n):
    best = None
    for i in range(n):
        x = i * 10**18
        if best is None or x > best: best = x
    return best
print(h(0), h(30))
def many(d):
    t = 0
    for i in range(3000):
        v = d.get(i % 3)
        if v is not None: t += v
        v = None
    return t
print(many({1: 10**20}))
