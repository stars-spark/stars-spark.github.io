---
title: "Building an External Admission and Scheduling Layer in Front of vLLM"
date: 2027-01-01T13:18:00+08:00
draft: false
tags: ["llm-serving", "vllm", "scheduling", "systems"]
cover: "/images/sloserve/clipping-tradeoff.png"
summary: "Measured lessons from building SLOServe in front of a real vLLM server: saturation behavior, aging threshold pitfalls, length-estimation audits, and length-aware output clipping."
---

Co-locating interactive requests and offline batch jobs on one GPU breaks down quickly near saturation. Interactive traffic cares about latency, while batch requests often generate long outputs. Send both directly into the same engine and short requests end up stuck behind long decodes.

To measure what an external layer can actually achieve, I built [SLOServe](https://github.com/stars-spark/SLOServe). It sits in front of a live vLLM server and handles admission, queueing, and routing without modifying vLLM's internal token scheduler. Keeping that boundary strict means the layer works with any OpenAI-compatible engine, and every measured shift in latency or SLO attainment comes strictly from external control rather than internal batching tweaks.

## A reproducible harness in front of real vLLM

Pure simulators miss too much of continuous batching: KV cache pressure, prefill preemption, and arrival jitter all distort queue dynamics. SLOServe splits the setup into four small pieces.

Scheduling policies live under `src/sloserve/router/policies/`, switching between `fcfs`, `static_priority`, and `slo_aware` through configuration. Admission and clipping sit in `src/sloserve/router/clipping.py` and `admission.py`, where a lightweight length predictor decides whether to lower the backend `max_tokens`. Workloads under `src/sloserve/workload/` support fixed-rate, Poisson bursty, and real-trace replay with seeded heavy-tailed output lengths. After each sweep, `src/sloserve/analysis/` records throughput, TTFT, TPOT, P50/P95/P99 latency, queue wait, per-class SLO attainment, rejection rate, Jain fairness, and GPU memory together so no policy can look good by quietly dropping hard requests.

The single-GPU results below run on one NVIDIA RTX 4080 Laptop GPU (12 GB) with `Qwen/Qwen3-0.6B`, vLLM 0.27.1, and PyTorch 2.13.0+cu130 on native Ubuntu. Extension runs on 2× V100S with `Qwen/Qwen2.5-7B-Instruct` and Azure LLM Inference traces are documented in `docs/REPORT.md`.

Reproducing a saturation sweep takes a few commands:

```bash
git clone https://github.com/stars-spark/SLOServe.git
cd SLOServe
uv sync
uv run pytest

# Start the pinned vLLM backend
scripts/serve.sh configs/base.yaml

# Run the multi-policy saturation sweep
uv run sloserve sweep --config configs/sweeps/expG-robust.yaml
```

Request-level JSONL logs, config hashes, and aggregate CSVs are written under `results/raw/`, and all figures regenerate directly from those files.

## SLO-aware scoring with a hard aging ceiling

Between `fcfs` and rigid `static_priority`, `src/sloserve/router/policies/slo_aware.py` scores each queued request by combining estimated service time, remaining deadline slack, and accumulated waiting time, all normalized by the request's own time budget.

```python
service_time = (
    self.input_token_seconds * request.input_tokens
    + self.output_token_seconds * self._estimated_output_tokens(request)
)
slack = request.deadline_time_s - now_s - service_time
waiting = now_s - request.arrival_time_s

score = (
    self.cost_weight * (service_time / budget)
    + self.slack_weight * (slack / budget)
    - self.waiting_weight * (waiting / budget)
)
```

Scoring alone can starve batch traffic under steady interactive arrivals. To bound worst-case wait, requests that wait past `aging_threshold_s` are promoted into a top oldest-first tier.

Across 6 independent seeds at saturation (3.0 rps), the trade-off between the three policies is clear:

![Saturation robustness across policies](/images/sloserve/saturation-robustness.png)

`static_priority` delivers the highest and tightest interactive SLO (`0.98 ± 0.01`), at the cost of the worst tail latency and batch starvation under deeper load. `fcfs` is weakest and most volatile (`0.57 ± 0.31`). `slo_aware` lands at `0.92 ± 0.07` interactive SLO while holding the best tail latency, throughput, and fairness with no batch starvation.

## Two pitfalls that mattered more than new heuristics

### Setting the aging ceiling too low turns SLO-aware back into FCFS

If `aging_threshold_s` sits below the saturated queue wait, nearly every queued request trips the ceiling and enters the class-blind oldest-first tier. The config says `slo_aware`, yet runtime behavior quietly collapses toward `fcfs`.

![Aging threshold trade-off](/images/sloserve/aging-tradeoff.png)

Expanding single-level aging into K graduated tiers gave no interactive SLO gain (`K=1` remained best). Floating the threshold dynamically with live queue congestion also failed, dropping interactive SLO to `0.39` versus `0.83–0.91` for fixed thresholds.

That failed experiment exposed why saturation runs looked noisy earlier: the default 3 s ceiling was simply too low. Raising the fixed threshold to 10–30 s lifted interactive SLO from `0.83` to `0.91` and shrank run-to-run standard deviation from `0.25` down to `0.08–0.10`.

### `max_tokens` is a ceiling, not realized output length

In the first length-estimation sweep, I sampled heavy-tailed targets, passed them to vLLM as `max_tokens`, and used those numbers as service-time estimates. Auditing the raw output logs showed that the model often emitted EOS early. Across 6 unclipped seeds, sampled targets correlated only weakly with realized output length (`r ≈ 0.33`).

To separate length-proxy behavior from exact-length scheduling, I added an explicit exact-length mode that sends matching `min_tokens` and `max_tokens`. All clipping measurements below run under that clean boundary.

## Why output clipping beats pure queue reordering

Reordering a queue moves work around without reducing total GPU time. When a heavy-tailed workload mixes in multi-thousand-token generations, the backend stays pinned regardless of how carefully the external queue is sorted.

In an M/G/1 queue, mean waiting time scales with the second moment of service time:

$$
E[W] = \frac{\lambda E[S^2]}{2(1 - \rho)}
$$

A small fraction of very long generations dominates $E[S^2]$. Truncating the tail at admission hits that term directly. In `src/sloserve/router/clipping.py`, a trained `LengthPredictor` flags requests expected to exceed `clip_max_tokens` and dispatches them with a reduced `backend_max_output_tokens`, while keeping the original target intact for accounting.

```python
def apply(self, request: RequestEnvelope) -> RequestEnvelope:
    if not self._config.clip_enabled:
        return request
    clip_max_tokens = self._config.clip_max_tokens
    if (
        self._estimated_output_tokens(request) <= clip_max_tokens
        or request.max_output_tokens <= clip_max_tokens
    ):
        return request
    return replace(request, backend_max_output_tokens=clip_max_tokens)
```

Capping predicted long outputs at 512 tokens shifts the queue sharply:

![Output clipping latency vs throughput trade-off](/images/sloserve/clipping-tradeoff.png)

Mean queue wait drops 10.6× (from `2.78 s` to `0.26 s`), and interactive SLO attainment rises from `0.26` to `0.73` — a larger gain than any pure ordering change produced. The underlying moments match the mechanism: mean service time $E[S]$ falls 1.75× while $E[S^2]$ falls 2.94×.

The cost is explicit: 43% of requests are cut short by about 1019 tokens on average, and total token throughput drops 36%. It is a utility-for-latency trade-off meant for overload degradation, not a free scheduling win.

## Where the repo goes next

At light-to-moderate saturation, `slo_aware` with a calibrated aging ceiling balances interactive SLO and batch fairness well. Under heavy-tailed overload, queue reordering runs out of room quickly, and admission-time output clipping becomes the main lever if degraded completeness is acceptable.

Later extensions in [stars-spark/SLOServe](https://github.com/stars-spark/SLOServe) add multi-replica routing (`round_robin`, `least_load`, `prefix_aware`, `slo_hybrid`), real Azure trace replay, and a C++20 hot-path core under `cpp/`. All raw runs, configs, and plots are committed in the repository.
