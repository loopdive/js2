export function bench_loop() {
    let s = 0;
    for (let i = 0; i < 1000000; i++)
        s = (s + i) | 0;
    return s;
}
