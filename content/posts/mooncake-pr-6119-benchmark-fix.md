---
title: "Fixing a Storage Benchmark Bug in Mooncake: Why 16 Threads Reported 315 MB/s"
date: 2027-01-01T15:32:00+08:00
draft: false
tags: ["mooncake", "open-source", "storage", "benchmark", "cpp"]
summary: "Walkthrough of my merged PR kvcache-ai/Mooncake#6119: diagnosing why multi-threaded storage throughput shrank with more threads, uncovering three verification bugs along the way, and validating the fix against fio."
---

Benchmarks and test harnesses are often the cleanest entry point when making an early upstream contribution to an inference infrastructure project. This post walks through my merged PR [kvcache-ai/Mooncake#6119](https://github.com/kvcache-ai/Mooncake/pull/6119), which touched a single file: `mooncake-store/benchmarks/storage_backend_bench.cpp`.

The symptom was hard to miss. Running cold reads on a single Samsung 990 PRO NVMe drive, 16 threads moved 12.5 GiB in 2.9 seconds — roughly **4.4 GB/s**, right in line with `fio`. Yet `storage_backend_bench` printed **315 MB/s**. Worse, scaling from 1 thread to 16 caused the reported number to *drop* from 569 MB/s down to 315 MB/s.

## Why adding threads made reported throughput shrink

Looking at `BenchmarkStats`, the cause was immediate. Throughput was computed by dividing total bytes by the sum of per-operation latencies:

$$
\text{Throughput}_{\text{old}} = \frac{\text{total\_bytes}}{\sum_{i} \text{latency}_i}
$$

With one thread running sequentially, the sum of per-op latencies roughly matches wall-clock time. With $N$ concurrent threads, latencies overlap in time, so the denominator grows to roughly $N \times T_{\text{wall}}$. The printed number collapses to a single thread's rate rather than aggregate throughput. As concurrency increases, contention raises per-op latency faster than total throughput grows, making a 4.4 GB/s run look slower at 16 threads than at 1.

## Three related bugs hiding in the same path

Switching the denominator to wall-clock time would have been a three-line diff, but reading the full `load` and `concurrent_load` loops surfaced three coupled issues:

1. **Verification ran inside the timed window.** In `concurrent_load`, `VerifyBuffer` sat between the start and end latches, and `load` verified inline after starting the timer. Moving to wall-clock throughput without relocating verification would fold CPU verification time into I/O throughput.
2. **`--verify` and `--verify_rate` were ignored.** `concurrent_load` verified every batch unconditionally instead of checking `ShouldVerify()`.
3. **Checksum failures never failed the run.** `concurrent_load` never called `CheckVerification()`. Mismatches were printed in per-run stats, yet the global failure counter stayed zero, the process exited `0`, and `--fail_fast` had no effect.

Taking an extra half hour to trace neighboring invariants usually turns a quick patch into a clean PR that maintainers actually trust.

## Separating wall-clock throughput from post-timer verification

The fix stays contained in `mooncake-store/benchmarks/storage_backend_bench.cpp` and splits cleanly into three parts.

First, `GetThroughputMBps()` now divides total bytes by the measured wall-clock duration (`GetElapsedSeconds()`), and the summary header reads `MB/s (wall)`. The old latency-sum figure is preserved as `GetBusyRateMBps()` and labeled explicitly as per-thread busy rate so harness overhead stays visible:

```cpp
double GetThroughputMBps() const {
    double wall_clock_sec = GetElapsedSeconds();
    return (wall_clock_sec > 0)
               ? (static_cast<double>(total_bytes_) / MB) / wall_clock_sec
               : 0;
}

double GetBusyRateMBps() const {
    double backend_time_sec = total_backend_time_ms_ / 1000.0;
    return (backend_time_sec > 0)
               ? (static_cast<double>(total_bytes_) / MB) / backend_time_sec
               : 0;
}
```

Second, a new `VerifyReadback()` helper re-reads the batches selected by `ShouldVerify()` *after* the timer stops, checking buffers through the `slice.ptr` entries left in the load map (in case a backend redirects slice pointers). In `concurrent_load`, a `timer_stopped` latch holds early-finishing worker threads until the main thread stops the wall clock, preventing readback I/O from stealing bandwidth from threads still being timed.

Third, `concurrent_load` now honors `--verify` / `--verify_rate` and reports failures through `CheckVerification()`.

## Validating the fix against `fio`

When changing a benchmark, numbers matter more than explanations. I ran before-and-after builds alternately on the same machine (Samsung 990 PRO 1 TB, ext4, 20 cores, 30 GiB RAM), 3 runs each taking medians, with the Bucket backend, 128 KiB values, batch size 32, 200 batches per thread, and page cache dropped between pre-population and timed reads (`--cache_mode=drop_cache_external`). Alongside it, I ran cold 128k `fio` `randread` with matching thread counts:

| Threads | Before: reported MB/s | Before: bytes / wall | After: reported MB/s | `fio` randread 128k (cold, MB/s) |
| --- | --- | --- | --- | --- |
| 1 | 569 | 457 | 510 | 529 |
| 2 | 594 | 964 | 1054 | 1069 |
| 4 | 629 | 2105 | 2221 | 2756 |
| 8 | 575 | 3951 | 4005 | 3816 |
| 16 | 315 | 4429 | 4404 | 4330 |

After the patch, reported throughput matches `bytes / wall` and tracks `fio` from 1 thread (`510` vs `529 MB/s`) up to 16 threads (`4404` vs `4330 MB/s`). For single-threaded cold `load`, wall time also dropped from `4.16 s` to `3.59 s` once verification left the timed loop.

## Calling out behavioral trade-offs upfront in the PR

One habit that speeds up upstream code review is listing subtle behavioral changes explicitly instead of hoping reviewers won't notice:

- Verification now validates a second readback of stored data (matching `offload`), which catches corrupted storage but not a transient single-read glitch.
- `load --fail_fast` now exits after the readback pass rather than mid-loop, preserving the same error and exit code.
- Single-threaded `offload` wall-clock throughput now includes `FillBuffer` and request setup between ops (~15% on my machine), while `Busy rate` retains the backend-only figure.

Spell out the root cause, back it with an external reference like `fio`, and state the trade-offs plainly — that combination makes reviewing and merging a PR straightforward.
