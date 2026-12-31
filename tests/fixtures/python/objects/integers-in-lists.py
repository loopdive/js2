TIMES = 50
M = 2 ** 64
def go(n):
    s = [1, 2, 3]
    x = 0
    d = {"a": 1}
    for i in range(n):
        s[i % 3] = (s[i % 3] * 6364136223846793005 + 1442695040888963407) % M
        d["a"] = d["a"] * 31 % M + s[0]
        s.reverse()
        x, y = s[0], s[1]
        s[0], s[1] = y, x
        for v in s: x = max(x, v)
    return s, d, x
print(go(TIMES))

