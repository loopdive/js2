//! Traits, closures, pointers to functions, patterns, and values that own others.
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BinaryHeap, HashMap, HashSet, VecDeque};
use std::fmt;
use std::rc::{Rc, Weak};

trait Animal {
    fn name(&self) -> String;
    fn legs(&self) -> u32 {
        4
    }
}
trait Loud: Animal {
    fn sound(&self) -> &'static str;
    fn describe(&self) -> String {
        format!("{} with {} legs says {}", self.name(), self.legs(), self.sound())
    }
}
struct Dog(String);
#[repr(align(32))]
struct Bird {
    wings: [u8; 2],
}
impl Animal for Dog {
    fn name(&self) -> String {
        self.0.clone()
    }
}
impl Loud for Dog {
    fn sound(&self) -> &'static str {
        "wuff"
    }
}
impl Animal for Bird {
    fn name(&self) -> String {
        format!("bird {:?}", self.wings)
    }
    fn legs(&self) -> u32 {
        2
    }
}
impl Loud for Bird {
    fn sound(&self) -> &'static str {
        "piep"
    }
}

struct Noisy<'a>(&'a str, &'a RefCell<Vec<String>>);
impl Drop for Noisy<'_> {
    fn drop(&mut self) {
        self.1.borrow_mut().push(format!("drop {}", self.0));
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
enum Token {
    Number(i64),
    Word(String),
    Pair(Box<Token>, Box<Token>),
    End,
}

#[derive(Debug)]
struct Node {
    value: i32,
    parent: RefCell<Weak<Node>>,
    children: RefCell<Vec<Rc<Node>>>,
}

#[derive(Debug)]
enum Failure {
    Parse(std::num::ParseIntError),
    Negative(i32),
}
impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Failure::Parse(error) => write!(f, "no number: {error}"),
            Failure::Negative(value) => write!(f, "{value} is negative"),
        }
    }
}
impl std::error::Error for Failure {}
impl From<std::num::ParseIntError> for Failure {
    fn from(error: std::num::ParseIntError) -> Self {
        Failure::Parse(error)
    }
}
fn positive(text: &str) -> Result<i32, Failure> {
    let value: i32 = text.trim().parse()?;
    if value < 0 {
        Err(Failure::Negative(value))
    } else {
        Ok(value)
    }
}

struct Fibonacci(u64, u64);
impl Iterator for Fibonacci {
    type Item = u64;
    fn next(&mut self) -> Option<u64> {
        (self.0, self.1) = (self.1, self.0 + self.1);
        Some(self.0)
    }
}

struct Matrix<const N: usize>([[i32; N]; N]);
impl<const N: usize> std::ops::Mul for &Matrix<N> {
    type Output = Matrix<N>;
    fn mul(self, other: Self) -> Matrix<N> {
        Matrix(std::array::from_fn(|y| {
            std::array::from_fn(|x| (0..N).map(|k| self.0[y][k] * other.0[k][x]).sum())
        }))
    }
}

fn ends(values: &[i32]) -> String {
    match values {
        [] => "nothing".into(),
        [one] => format!("only {one}"),
        [first, middle @ .., last] => format!("{first} to {last} around {middle:?}"),
    }
}

fn compose(functions: Vec<Box<dyn Fn(i32) -> i32>>) -> impl Fn(i32) -> i32 {
    move |start| functions.iter().fold(start, |value, function| function(value))
}

fn traits() {
    let animals: Vec<Box<dyn Loud>> = vec![Box::new(Dog("Bello".into())), Box::new(Bird { wings: [1, 2] })];
    for animal in &animals {
        println!("{}", animal.describe());
        let upcast: &dyn Animal = animal.as_ref();
        println!("{} {} {}", upcast.name(), size_of_val(upcast), align_of_val(upcast));
    }
    let shared: Rc<dyn Loud> = Rc::new(Bird { wings: [3, 4] });
    println!("{} {}", shared.describe(), Rc::strong_count(&shared.clone()));
    let any: Box<dyn std::any::Any> = Box::new(5u16);
    println!("{:?} {:?}", any.downcast_ref::<u16>(), any.downcast_ref::<i16>());
}

fn closures() {
    let mut total = 0;
    (1..=10).filter(|n| n % 3 != 0).for_each(|n| total += n);
    let offset = 7;
    let all = compose(vec![
        Box::new(move |x| x + offset),
        Box::new(|x| x * 2),
        Box::new(i32::abs),
    ]);
    let pointers: [(&str, fn(f64) -> f64); 3] = [("sqrt", f64::sqrt), ("floor", f64::floor), ("half", |x| x / 2.0)];
    println!(
        "{total} {} {}",
        all(-30),
        pointers
            .iter()
            .map(|(name, f)| format!("{name}={}", f(10.5)))
            .collect::<String>()
    );
    let once: Box<dyn FnOnce(&str) -> String> = {
        let owned = String::from("owned");
        Box::new(move |more| owned + more)
    };
    println!("{}", once(" text"));
    let counter = Cell::new(0);
    let mut calls: Vec<Box<dyn FnMut() -> i32 + '_>> = Vec::new();
    for step in [1, 10, 100] {
        let counter = &counter;
        calls.push(Box::new(move || {
            counter.set(counter.get() + step);
            counter.get()
        }));
    }
    println!(
        "{:?}",
        calls.iter_mut().chain([]).map(|call| call()).collect::<Vec<_>>()
    );
}

fn owners() {
    let log = RefCell::new(vec![]);
    {
        let first = Noisy("first", &log);
        let _all: Vec<Noisy> = vec![Noisy("second", &log), first];
        let kept = Some(Noisy("third", &log));
        drop(kept);
        let _last: Box<dyn Send>;
    }
    println!("{:?}", log.borrow());
    let leaf = Rc::new(Node {
        value: 3,
        parent: RefCell::default(),
        children: RefCell::default(),
    });
    let branch = Rc::new(Node {
        value: 5,
        parent: RefCell::default(),
        children: RefCell::new(vec![leaf.clone()]),
    });
    *leaf.parent.borrow_mut() = Rc::downgrade(&branch);
    let parent = leaf.parent.borrow().upgrade().map(|node| node.value);
    let sum: i32 = branch.children.borrow().iter().map(|node| node.value).sum();
    println!(
        "{parent:?} {sum} {} {}",
        Rc::strong_count(&leaf),
        Rc::weak_count(&branch)
    );
    let text: Rc<str> = "shared".into();
    let list: Rc<[Token]> = vec![Token::End, Token::Number(-1)].into();
    println!("{text} {list:?}");
}

fn collections() {
    let text = "the quick brown fox jumps over the lazy dog and the cat";
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for word in text.split_whitespace() {
        *counts.entry(word).or_default() += 1;
    }
    let mut sorted: Vec<_> = counts.into_iter().collect();
    sorted.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    println!("{:?}", &sorted[..4]);
    let tree: BTreeMap<char, Vec<usize>> = text.char_indices().fold(BTreeMap::new(), |mut tree, (at, c)| {
        tree.entry(c).or_insert_with(Vec::new).push(at);
        tree
    });
    println!("{:?}", tree.range('p'..'t').collect::<Vec<_>>());
    let unique: HashSet<Token> = [Token::End, Token::Word("a".into()), Token::End].into_iter().collect();
    let mut heap: BinaryHeap<u32> = [5, 1, 8, 3].into();
    let mut queue: VecDeque<_> = (0..5).collect();
    queue.rotate_left(2);
    queue.push_front(heap.pop().unwrap());
    println!("{} {queue:?} {:?}", unique.len(), heap.into_sorted_vec());
    let mut tokens = vec![
        Token::Word("b".into()),
        Token::Pair(Box::new(Token::Number(1)), Box::new(Token::End)),
        Token::Number(9),
        Token::Word("a".into()),
        Token::Number(-9),
    ];
    tokens.sort();
    println!("{tokens:?}");
    let mut numbers: Vec<u32> = (0..2000u32).map(|n| n.wrapping_mul(2654435761) >> 7).collect();
    numbers.sort_unstable();
    let ordered = numbers.windows(2).all(|pair| pair[0] <= pair[1]);
    println!("{ordered} {} {:?}", numbers[1000], numbers.binary_search(&numbers[77]));
}

fn main() {
    traits();
    closures();
    owners();
    collections();
    for text in ["42", " -7 ", "x1", ""] {
        match positive(text) {
            Ok(value) => println!("{value}"),
            Err(failure) => println!("{failure}"),
        }
    }
    println!(
        "{:?}",
        Fibonacci(0, 1)
            .skip(5)
            .step_by(3)
            .take_while(|&n| n < 5000)
            .collect::<Vec<_>>()
    );
    let square = &Matrix([[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
    println!("{:?}", (&(square * square) * square).0);
    println!("{} | {} | {}", ends(&[]), ends(&[1]), ends(&[1, 2, 3, 4]));
    let label = 'outer: loop {
        for (y, row) in square.0.iter().enumerate() {
            if let Some(x) = row.iter().position(|&n| n == 6) {
                break 'outer (y, x);
            }
        }
    };
    println!(
        "{label:?} {}",
        "Größe → ß"
            .chars()
            .rev()
            .flat_map(char::to_uppercase)
            .collect::<String>()
    );
}
