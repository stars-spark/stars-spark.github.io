---
title: "在 vLLM 前手写外部准入与调度，从队列重排到长度截断"
date: 2027-01-01T13:18:00+08:00
draft: false
tags: ["llm-serving", "vllm", "scheduling", "systems"]
cover: "/images/sloserve/clipping-tradeoff.png"
summary: "记录我在真实 vLLM 引擎前搭建外部调度与准入层 SLOServe 的过程，包括饱和点对比、老化阈值踩坑、长度预测审计，以及输出截断的延迟与吞吐实测。"
---

把在线交互请求和离线批处理任务放到同一张卡上跑，负载一接近饱和，短请求很快就会被前面的长输出堵住。

为了测清楚在推理引擎外面做调度到底能起多大作用，我写了 [SLOServe](https://github.com/stars-spark/SLOServe)。它挂在真实 vLLM 服务器前面，只管准入、排队和路由，不改 vLLM 内部的 token 调度器。这样可以直接套在任何兼容 OpenAI 接口的引擎前面，测出来的延迟和达标率变化也只来自外部排队，不会和引擎内部批处理搅在一起。

## 挂在真实 vLLM 前面的评测框架

做调度实验如果只跑模拟器，很容易忽略连续批处理里 KV cache 占用、prefill 抢占和请求到达抖动带来的真实开销。SLOServe 的结构拆成四部分。

策略接口放在 `src/sloserve/router/policies/`，通过配置在 `fcfs`、`static_priority` 和 `slo_aware` 之间切换。请求进队前先经过 `src/sloserve/router/clipping.py` 和 `admission.py`，由长度预测器决定要不要压低发往后端的 `max_tokens`。压测负载在 `src/sloserve/workload/` 里生成，支持固定速率、泊松突发和真实轨迹回放，重尾输出长度按对数正态混合分布采样，由随机种子固定。每次扫描结束后，`src/sloserve/analysis/` 会把吞吐、TTFT、TPOT、P50/P95/P99 延迟、排队时间、分类 SLO 达标率、拒绝率、Jain 公平性和显存占用一并落盘，避免某个策略靠丢弃难请求来拉高单一项数字。

下面几组主体实测跑在单张 RTX 4080 Laptop 12 GB 显卡上，模型是 `Qwen/Qwen3-0.6B`，后端版本固定为 vLLM 0.27.1、PyTorch 2.13.0+cu130，环境是原生 Ubuntu。仓库的 `docs/REPORT.md` 里另有一组双卡 V100S 跑 `Qwen/Qwen2.5-7B-Instruct` 和 Azure 真实轨迹的扩展实验。

本地复现只需要几条命令。

```bash
git clone https://github.com/stars-spark/SLOServe.git
cd SLOServe
uv sync
uv run pytest

# 启动固定配置的 vLLM 后端
scripts/serve.sh configs/base.yaml

# 对在线端点运行饱和点多策略扫描
uv run sloserve sweep --config configs/sweeps/expG-robust.yaml
```

请求级 JSONL、配置哈希和汇总 CSV 会写进 `results/raw/`，画图脚本直接读原始文件出图。

## 带老化兜底的 SLO 调度

`fcfs` 不区分请求类型，`static_priority` 又容易把低优先级任务饿死。折中的做法是在 `src/sloserve/router/policies/slo_aware.py` 里给队列中的每个请求算一个归一化分数，把预估服务时长、离截止时间的剩余裕度 slack 和已等待时间合在一起，除以该请求自己的时间预算。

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

为了防止高负载下批处理请求长期排不到队头，我在打分之外加了硬老化阈值 `aging_threshold_s`。请求等待超过这个时间，就会进入最高老化层，按最老优先放行。

在每秒 3.0 个请求的饱和点上跑 6 个独立随机种子，三种策略的均值和波动见图 1。

![饱和点多策略稳健性对比](/images/sloserve/saturation-robustness.png)

`static_priority` 的交互 SLO 达标率最高也最稳，达到 `0.98 ± 0.01`，但尾延迟最差，负载再往上走就会饿死批处理请求。`fcfs` 表现最差，交互达标率只有 `0.57 ± 0.31`。`slo_aware` 的交互达标率是 `0.92 ± 0.07`，单项没超过静态优先级，但尾延迟、吞吐和公平性都更好，也没有出现批处理饿死。

## 调参和审计里踩到的几个坑

### 老化阈值设太低，调度会退化成 FCFS

硬老化用来防饿死，但如果 `aging_threshold_s` 比饱和时的平均排队时间还短，队列里大部分请求都会撞上阈值，一起进到不区分优先级的最老优先层。配置写的是 `slo_aware`，实际跑出来的行为接近 `fcfs`。图 2 是不同老化阈值下交互达标率和批处理等待时间的变化。

![老化阈值权衡曲线](/images/sloserve/aging-tradeoff.png)

我先试过把单层老化拆成 K 级渐进老化，交互 SLO 没有提升，`K=1` 反而最好。后来又试了跟着队列拥堵程度浮动的自适应阈值，交互达标率掉到了 `0.39`，远不如固定阈值的 `0.83` 到 `0.91`。

这组失败实验顺带查出了之前波动大的原因。起初我以为饱和点上 `± 0.25` 的方差来自引擎本身，排查后才发现是默认的 3 秒阈值设低了。把固定阈值调到 10 秒到 30 秒，交互达标率从 `0.83` 升到 `0.91`，多次运行的标准差从 `0.25` 收敛到 `0.08` 到 `0.10`。起决定作用的是阈值数值本身，把老化层级做复杂没有帮助。

### `max_tokens` 不能当成真实输出长度

做长度感知调度时，第一版实验我按重尾分布采样目标长度，直接作为 `max_tokens` 发给 vLLM，再用这个数估算服务时间。后来核对真实输出日志，发现模型经常提前生成 EOS 停下来，`max_tokens` 只是一个上限。6 组不截断的实测种子里，采样目标和实际输出长度的相关系数只有 `r ≈ 0.33`。

第一版结果实际测的是「上限代理调度」，算不上已知真实长度的理想调度。后来我在压测客户端里加了默认关闭的精确长度模式，同时传相等的 `min_tokens` 和 `max_tokens`，把实验边界定死。后面的截断实验都在这个模式下运行。

## 截断长输出为什么比队列重排更管用

队列重排只改变先后顺序，不减少总计算量。重尾负载里只要混进一批上千 token 的长请求，GPU 长时间被占满，外面怎么打分，队列还是会越排越长。

M/G/1 排队模型里的平均等待时间公式如下。

$$
E[W] = \frac{\lambda E[S^2]}{2(1 - \rho)}
$$

排队等待受服务时间的二阶矩 $E[S^2]$ 支配。重尾分布里少数极长请求会把 $E[S^2]$ 拉得很高，所以在准入边界直接把长尾削掉，见效比调整顺序快得多。

截断逻辑写在 `src/sloserve/router/clipping.py` 里，不到五十行。请求进来后先过训练好的 `LengthPredictor`，只有预测输出超过 `clip_max_tokens` 时，才把发往后端的 `backend_max_output_tokens` 压到上限，原始目标长度照样保留，方便事后算截断损失。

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

把截断上限设在 512 tokens，重尾负载下的延迟和吞吐变化见图 3。

![输出截断延迟与吞吐权衡](/images/sloserve/clipping-tradeoff.png)

平均排队等待从 `2.78 s` 降到 `0.26 s`，缩短了 10.6 倍，交互 SLO 达标率从 `0.26` 涨到 `0.73`，幅度超过了前面几周所有纯调度改动。底层统计也对得上公式，平均服务时间 $E[S]$ 下降 1.75 倍，二阶矩 $E[S^2]$ 下降 2.94 倍。

代价也很明确。43% 的请求被提前截断，平均少生成约 1019 个 token，总 token 吞吐掉了 36%。这是拿输出完整度换低延迟，适合放进高负载时的过载降级里，不能当成无损优化。

## 后面接着做了什么

轻度到中度饱和时，校准过老化阈值的 `slo_aware` 能在交互达标率和批处理防饿死之间取得平衡。到了重尾过载区，队列重排能挤出来的空间很小，在业务允许降级的前提下，限制长输出压低 $E[S^2]$ 是更直接的办法。

仓库后面又补了多副本路由，支持 `round_robin`、`least_load`、`prefix_aware` 和 `slo_hybrid`，另外把热路径的打分、老化和三级过载保护用 C++20 写了一版放在 `cpp/` 目录下。想复现或改参数跑新对比，直接改 `configs/sweeps/` 里的配置就行。完整代码、原始数据和实验报告都在 [stars-spark/SLOServe](https://github.com/stars-spark/SLOServe)。
