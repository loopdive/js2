//! Times the core natively on recorded columns. usage: bench <prefix> <rounds>
use js2_dead_code::{Function, Module, js2_count_flagged, js2_dead_code};
use std::sync::Barrier;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Instant;

fn read(path: &str) -> Vec<Vec<i32>> {
    let bytes = std::fs::read(path).unwrap_or_else(|error| panic!("{path}: {error}"));
    let words: Vec<i32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|word| i32::from_le_bytes(*word))
        .collect();
    let count = words[0] as usize;
    let mut at = 1 + count;
    words[1..=count]
        .iter()
        .map(|&length| {
            at += length as usize;
            words[at - length as usize..at].to_vec()
        })
        .collect()
}

#[derive(Clone, Copy)]
struct Shared(*const Module, *mut i32);
unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}

/// The places of the changed columns in the list of all, as `CHANGED` in `harness/layout.ts`.
const CHANGED: [usize; 11] = [1, 7, 10, 11, 12, 13, 14, 15, 16, 17, 18];

fn main() {
    let arguments: Vec<String> = std::env::args().collect();
    let kept = read(&format!("{}.in", arguments[1]));
    let want = read(&format!("{}.want", arguments[1]));
    let rounds: usize = arguments[2].parse().unwrap();
    let mut columns = kept.clone();
    let mut at = columns.iter_mut().map(|column| column.as_mut_ptr());
    let mut next = || at.next().unwrap();
    let module = Module {
        flags: next(),
        part: next(),
        result: next(),
        uses: next(),
        use_count: next(),
        buffers: next(),
        buffer_count: next(),
        next: next(),
        alloc: next(),
        operands: next(),
        firsts: next(),
        block_first: next(),
        block_uses: next(),
        block_use_count: next(),
        block_targets: next(),
        block_target_count: next(),
        block_source: next(),
        targets: next(),
        functions: next().cast::<Function>(),
        flag_count: kept[0].len() as u32,
    };
    let rows = (kept[18].len() / 12) as u32;
    let words = kept[18]
        .chunks(12)
        .map(|f| 2 * f[10] + f[7] + f[9] + 1 + (f[10] + f[1] + f[7]) / 4 + 4)
        .max()
        .unwrap();
    let mut dropped = vec![0i32; kept[1].len() + rows as usize];
    let shared = Shared(&module, dropped.as_mut_ptr());
    let reset = || {
        for column in CHANGED {
            let target = [
                module.part,
                module.next,
                module.firsts,
                module.block_first,
                module.block_uses,
                module.block_use_count,
                module.block_targets,
                module.block_target_count,
                module.block_source,
                module.targets,
                module.functions.cast(),
            ][CHANGED.iter().position(|&c| c == column).unwrap()];
            unsafe {
                std::ptr::copy_nonoverlapping(kept[column].as_ptr(), target, kept[column].len())
            };
        }
    };
    for threads in [1usize, 2, 4] {
        let turn = AtomicU32::new(0);
        let (start, end) = (Barrier::new(threads), Barrier::new(threads));
        let mut times = Vec::new();
        let work = |scratch: &mut Vec<i32>| {
            let all = shared;
            loop {
                let first = turn.fetch_add(8, Ordering::Relaxed);
                if first >= rows {
                    break;
                }
                let status = unsafe {
                    js2_dead_code(
                        all.0,
                        first,
                        8.min(rows - first),
                        scratch.as_mut_ptr(),
                        words as u32,
                        all.1,
                    )
                };
                assert_eq!(status, 0);
            }
        };
        std::thread::scope(|scope| {
            for _ in 1..threads {
                scope.spawn(|| {
                    let mut scratch = vec![0i32; words as usize];
                    for _ in 0..rounds {
                        start.wait();
                        work(&mut scratch);
                        end.wait();
                    }
                });
            }
            let mut scratch = vec![0i32; words as usize];
            for _ in 0..rounds {
                reset();
                turn.store(0, Ordering::SeqCst);
                let from = Instant::now();
                start.wait();
                work(&mut scratch);
                end.wait();
                times.push(from.elapsed().as_secs_f64() * 1e3);
            }
        });
        check(&columns, &want, &kept[18], &dropped);
        println!("native {threads} threads: {}", summary(&mut times));
    }
    let flags: Vec<i32> = kept[1]
        .iter()
        .map(|&part| if part < 0 { 0 } else { kept[0][part as usize] })
        .collect();
    let mut times: Vec<f64> = (0..rounds)
        .map(|_| {
            let from = Instant::now();
            std::hint::black_box(unsafe {
                js2_count_flagged(flags.as_ptr(), flags.len() as u32, 1)
            });
            from.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    println!("native scan: {}", summary(&mut times));
}

fn summary(times: &mut [f64]) -> String {
    let first = times[0];
    times.sort_by(f64::total_cmp);
    format!(
        "first {first:.3} median {:.3} least {:.3} ms",
        times[times.len() / 2],
        times[0]
    )
}

/// Every changed column and every dropped allocation, function by function.
fn check(columns: &[Vec<i32>], want: &[Vec<i32>], before: &[i32], dropped: &[i32]) {
    let (functions, wanted) = (&columns[18], &want[10]);
    let mut list = 0;
    for row in 0..functions.len() / 12 {
        let (is, was, to) = (
            &functions[row * 12..][..12],
            &before[row * 12..][..12],
            &wanted[row * 12..][..12],
        );
        assert_eq!((is[7], is[11]), (to[7], to[11]), "function {row}");
        // Places in `want` have moved up where blocks are gone.
        for (index, start, count) in [(0, 0, 1), (1, 0, 1), (2, 4, 5)] {
            let same = columns[CHANGED[index]][was[start] as usize..][..was[count] as usize]
                == want[index][to[start] as usize..][..was[count] as usize];
            assert!(same, "column {index} of function {row}");
        }
        for index in 3..9 {
            let same = columns[CHANGED[index]][was[6] as usize..][..to[7] as usize]
                == want[index][to[6] as usize..][..to[7] as usize];
            assert!(same, "column {index} of function {row}");
        }
        let same = columns[17][was[8] as usize..][..to[9] as usize]
            == want[9][to[8] as usize..][..to[9] as usize];
        assert!(same, "targets of function {row}");
        let expected = &want[11][list..][..1 + want[11][list] as usize];
        assert_eq!(
            &dropped[was[0] as usize + row..][..expected.len()],
            expected,
            "dropped of function {row}"
        );
        list += expected.len();
    }
}
