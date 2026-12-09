//! `cargo bench -p orbit-search`: search latency on 50 000 blocks against the 50 ms p95 budget.

use std::time::{Duration, Instant};

use orbit_core::{BlockKind, Uuid};
use orbit_search::{IndexedBlock, SearchIndex, SearchQuery};

const BLOCKS: usize = 50_000;
const QUERIES: usize = 500;
const BUDGET: Duration = Duration::from_millis(50);

const WORDS: &[&str] = &[
    "réunion",
    "budget",
    "équipe",
    "client",
    "projet",
    "lancement",
    "recrutement",
    "design",
    "facture",
    "contrat",
    "planning",
    "revue",
    "sprint",
    "démo",
    "serveur",
    "synchro",
    "notes",
    "rapport",
    "marketing",
    "produit",
    "roadmap",
    "atelier",
    "formation",
    "support",
    "incident",
];

/// Deterministic pseudo-random numbers, so every run indexes the same corpus.
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as usize
    }
    fn word(&mut self) -> &'static str {
        WORDS[self.next() % WORDS.len()]
    }
    fn sentence(&mut self, words: usize) -> String {
        (0..words)
            .map(|_| self.word())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

fn main() {
    let mut rng = Lcg(42);
    let kinds = [
        BlockKind::Doc,
        BlockKind::Task,
        BlockKind::Mail,
        BlockKind::Person,
    ];
    let blocks: Vec<IndexedBlock> = (0..BLOCKS)
        .map(|i| IndexedBlock {
            id: Uuid::now_v7(),
            kind: kinds[i % kinds.len()],
            title: rng.sentence(4),
            body: rng.sentence(60),
            tags: vec![WORDS[i % 5].to_owned()],
            updated_ms: i as i64,
        })
        .collect();

    let index = match SearchIndex::in_memory() {
        Ok(index) => index,
        Err(error) => {
            eprintln!("index: {error}");
            std::process::exit(1);
        }
    };
    let started = Instant::now();
    for chunk in blocks.chunks(5_000) {
        if let Err(error) = index.apply(chunk, &[]) {
            eprintln!("indexing: {error}");
            std::process::exit(1);
        }
    }
    println!("indexed {BLOCKS} blocks in {:?}", started.elapsed());

    let mut timings = Vec::with_capacity(QUERIES);
    for i in 0..QUERIES {
        let text = match i % 4 {
            0 => rng.word().to_owned(),
            1 => format!("{} {}", rng.word(), &rng.word()[..3]),
            2 => format!("\"{} {}\"", rng.word(), rng.word()),
            _ => format!("{} {}", rng.word(), rng.word()),
        };
        let query = SearchQuery {
            text,
            kinds: if i % 3 == 0 {
                vec![BlockKind::Task]
            } else {
                vec![]
            },
            tags: if i % 5 == 0 {
                vec![WORDS[0].to_owned()]
            } else {
                vec![]
            },
            all_tags: false,
            limit: 20,
        };
        let started = Instant::now();
        if let Err(error) = index.search(&query) {
            eprintln!("search: {error}");
            std::process::exit(1);
        }
        timings.push(started.elapsed());
    }
    timings.sort();
    let p50 = timings[QUERIES / 2];
    let p95 = timings[QUERIES * 95 / 100];
    let max = timings[QUERIES - 1];
    println!("search over {BLOCKS} blocks: p50 {p50:?}, p95 {p95:?}, max {max:?} (budget p95 < {BUDGET:?})");
    if p95 > BUDGET {
        eprintln!("FAIL: p95 over budget");
        std::process::exit(1);
    }
}
