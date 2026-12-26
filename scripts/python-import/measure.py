# `measure` of main.ts in Python, appended to readings.py: no round crosses to JavaScript.
def measure(rounds: int) -> float:
    many: list[float] = []
    for i in range(1000):
        many.append(float(i * 7919 % 997))
    result = 0.0
    for _round in range(rounds):
        result += summarize(many).mean + smooth(many, 5)[999]
    return result
