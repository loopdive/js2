export function bench_string() {
    let str = "";
    for (let i = 0; i < 1000; i++)
        str = str + "abcde";
    return str.length;
}
