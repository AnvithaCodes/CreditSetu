# Quarantined end-to-end tests

A test that still fails now and then after its root cause has been worked on is tagged
`@flaky` instead of deleted. It keeps running on every push, as its own CI step that never fails
the build, and it is counted in [TESTS.md](../../../TESTS.md). The main end-to-end run
leaves it out (`--grep-invert "@visual|@flaky"`). Each quarantined test carries an `issue`
annotation that points to its entry below.

Run them locally with `npx playwright test --grep @flaky --repeat-each=5`.

To release a test from quarantine, remove its tag and annotation and delete its entry here.
Before that, it must pass 5 repeats in a row (`--repeat-each=5 --retries=0 --workers=2`) beside
the rest of the suite.

## lcp-budget

`landing.spec.ts`: **web vitals: LCP under 2.5s on the landing**

- **Symptom.** LCP measured 2.9 to 4.6 s in about 1 run in 3 of the full suite, and 0.6 to
  1.1 s when the test ran alone.
- **Fixed so far.**
  - The LCP element, the prerendered hero sky image, was fetched with `fetchpriority="low"`.
    It is now `high`.
  - The measurement no longer sleeps for 1.5 s. It waits for the counters, the fonts and the
    motion to settle, then flushes the observers.
  - The page is loaded once warm, so the cold fetch does not count.
- **What is left.** A stopwatch budget in a 2-worker run also measures the other worker's CPU
  use. The worst runs came while the queue's 10,000-row test was running beside it. No test
  change can make that time deterministic.
- **Still enforced, and blocking.**
  - "web vitals: CLS under 0.05 on the landing, and its LCP element is the hero, fetched first"
    checks the layout shift. It also checks the cause of the slow LCP (the element and its
    fetch priority) without timing anything.
  - The Lighthouse CI job fails if desktop LCP on `/` is over 2.5 s. That run measures one page
    at a time on an idle runner.
- **Release when** the suite has its own single-worker performance project, or LCP is measured
  from a trace.
