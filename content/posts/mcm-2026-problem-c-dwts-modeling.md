---
title: "2026 MCM Problem C (Meritorious Winner): Bayesian Latent-Vote Inversion and Tri-Tiered Scoring Design"
date: 2026-02-01T21:00:00+08:00
draft: false
tags: ["mathematical-modeling", "mcm", "bayesian-inference", "mcmc", "mechanism-design"]
cover: "/images/mcm-2026-c/fig9_evaluative_rift.png"
summary: "Summary of our 2026 MCM Problem C Meritorious Winner solution: inverting unobserved fan vote shares across 34 seasons of Dancing with the Stars via Constrained Maximum Entropy MCMC, quantifying the judge-fan evaluative rift, and validating a Tri-Tiered Safety Net scoring format."
---

Problem C of the 2026 Mathematical Contest in Modeling (MCM), where I served as Team Leader and earned a Meritorious Winner award, investigates 34 seasons of *Dancing with the Stars* (DWTS). The competition hinges on an asymmetric information mechanism: weekly judge scores are public, fan votes are never disclosed, and both inputs jointly decide who goes home. Across three decades of broadcasts, that structure has repeatedly produced polar outcomes, from top-scoring dancers exiting early to low-scoring celebrities riding fan enthusiasm all the way to the finale.

> [!SUMMARY]
> Constrained Maximum Entropy MCMC with temporal priors reconstructs unobserved fan vote shares across 34 seasons (`0.812` calibrated trajectory consistency); counterfactual simulation shows Ranking vs. Percentage rules diverge in `~15%` of weeks; dual-channel regression quantifies a `-0.30 SD/decade` judge age penalty vs. a `+0.82 SD` Derek Hough technical premium; the Tri-Tiered Safety Net (TTSN) intercepts low-score outliers such as S27 Bobby Bones before the title.

We approached the problem as a four-stage quantitative pipeline: Bayesian inverse inference of latent fan vote shares from binary eliminations, counterfactual discrete-event simulation across historical rule sets, dual-channel standardized regression to isolate judge-versus-fan preference gaps, and a three-layer scoring redesign evaluated through historical backtesting and parameter perturbation tests.

| Field | Details |
| :--- | :--- |
| Competition | 2026 Mathematical Contest in Modeling (MCM) |
| Organizer | Consortium for Mathematics and Its Applications (COMAP) |
| Competition Level | International Undergraduate Mathematical Modeling Competition |
| Role & Award | Team Leader; Problem C (*Data With The Stars*), Meritorious Winner (`8.5%` Meritorious or higher among 13,185 Problem C teams in 2026) |
| Official Website | [COMAP MCM/ICM Official Portal](https://www.comap.org/contests/mcm-icm) |
| Problem Links | [2026 MCM Problems Index](https://www.contest.comap.com/undergraduate/contests/mcm/contests/2026/problems/) · [2026 MCM Problem C Official PDF](https://www.contest.comap.com/undergraduate/contests/mcm/contests/2026/problems/2026_MCM_Problem_C.pdf) |

![CMETP Bayesian latent vote inversion pipeline and holistic architecture (Original Paper Figure 3)](/images/mcm-2026-c/fig3_cmetp_architecture.png)

## Latent Fan-Vote Inversion with CMETP

Recovering continuous fan vote shares $\mathbf{v}_t = [v_{1,t}, \dots, v_{n,t}]^\top$ on the probability simplex ($\sum_{i=1}^n v_{i,t} = 1$) from weekly judge scores $\mathbf{J}_t$ and a single binary elimination index $E_t$ is an ill-posed inverse problem. To remove scale inconsistencies between 30-point and 40-point panels across seasons, raw judge scores are first normalized to `[0, 10]`. We also compiled historical "Bottom Two" public records to tighten feasible regions during calibration.

Across 34 seasons, DWTS alternated primarily between two combination rules. Early seasons used a Ranking-based formula summing discrete judge and fan ranks:

$$S_{i,t}^{\text{Rank}} = R(J_{i,t}) + R(v_{i,t})$$

Most intermediate seasons switched to a Percentage-based linear combination of normalized score share and vote share:

$$S_{i,t}^{\text{Percent}} = 0.5 \cdot \frac{J_{i,t}}{\sum_k J_{k,t}} + 0.5 \cdot v_{i,t}$$

To construct a smooth likelihood surface for MCMC sampling, weekly elimination probabilities are modeled through a soft-selection likelihood controlled by sharpness parameter $\kappa$:

$$P(E_t = i \mid \mathbf{v}_t, \mathbf{J}_t) = \frac{\exp(-\kappa S_{i,t})}{\sum_j \exp(-\kappa S_{j,t})}$$

Because a single weekly elimination under-determines $n-1$ continuous vote shares, we regularize the inverse problem with a Constrained Maximum Entropy model with Temporal Priors (CMETP). Combining a symmetric Dirichlet baseline with a log-space random walk encodes week-to-week voter inertia parameterized by smoothing coefficient $\tau$:

$$P(\mathbf{v}_t \mid \mathbf{v}_{t-1}) \propto \left(\prod_{i=1}^n v_{i,t}^{\alpha_0 - 1}\right) \exp\!\left(-\frac{1}{2\tau^2}\|\log \mathbf{v}_t - \log \mathbf{v}_{t-1}\|_2^2\right)$$

Posterior inference runs Metropolis-Hastings sampling with log-space Gaussian proposals ($\mathbf{z}^* = \log \mathbf{v}_t^{(k)} + \boldsymbol{\epsilon}$) projected back onto the simplex via Softmax, guaranteeing strict non-negativity and unit-sum constraints at every draw. After a `1200`-step burn-in and thinning, each contestant receives weekly posterior mean shares $\hat{v}_{i,t}$ and `90%` credible intervals.

Incorporating supplementary Bottom-Two records lifts full-season trajectory consistency to `0.812` (up from a `0.67` Season 1 Ranking baseline). Low-consistency anomaly weeks align directly with documented shock eliminations where the weekly #1 judge scorer went home, including Juan Pablo Di Pace (S27 W8), Heather Morris (S24 W6), and Simone Biles (S24 W9). Posterior uncertainty, measured by Relative Credible Interval Width (RCIW), displays two structural signatures: macro-level negative correlation with judge score variance (tightly clustered semi-final scores weaken constraint geometry and widen intervals), and a micro-level inverted U-shape across ranks (narrowest intervals for clear leaders and laggards, widest uncertainty in the middle tier, while elimination-boundary decisions remain stable).

## Counterfactual Simulation: Capping vs. Amplification

Feeding the reconstructed vote distributions into a discrete-event simulator across Seasons 1 through 34 isolates how scoring rules reshape survival. We define the Fan Bias Index $\Omega_M = \Pr(e_M \neq e_J)$ as the share of weeks in which mechanism $M$ eliminates a different contestant than a judges-only rule.

![Comparison of weekly survival probability under Ranking vs. Percentage rules (Original Paper Figure 8)](/images/mcm-2026-c/fig8_survival_probability.png)

The two historical rules behave differently at the tail. Ranking imposes a discrete capping effect: once a popular contestant reaches first place in fan votes, additional voting volume yields zero marginal rank points. Percentage combination creates a linear amplification effect: when judge scores cluster between `7` and `9`, a `35%` fan-vote share easily overrides any technical deficit.

Across 34 simulated seasons, Ranking and Percentage rules diverge in roughly `15%` of competition weeks. As shown above, Ranking produces a steep survival cutoff between normalized judge scores `6` and `7.5`, whereas Percentage leaves a flat survival tail across scores `4` to `7`, giving a score-`5` dancer roughly `+0.45` higher weekly survival probability.

The table below summarizes counterfactual trajectories for historically controversial low-score survivors across alternative rules (compiled from Tables 4 and 5 of the paper):

| Contestant | Season | Actual Finish | Alternative Format (Table 4) | Rank + Save (Table 4) | TTSN Format (Table 5) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Jerry Rice | S2 | Runner-up | Eliminated W3 / W5 | Eliminated W3 | Eliminated W7 |
| Billy Ray Cyrus | S4 | 5th Place | 5th Place | Eliminated W6 | — |
| Bristol Palin | S11 | 3rd Place | 4th Place | Eliminated W5 | Eliminated W5 |
| Bill Engvall | S17 | 4th Place | — | — | Eliminated W6 |
| Bobby Bones | S27 | Winner | Eliminated W8 | Eliminated W8 | Eliminated W9 (Blocked Win) |

Bobby Bones (S27) illustrates the Percentage loophole most starkly. Posterior inference estimates his vote share near `35%` and above in late weeks, enough to neutralize low judge marks under linear weighting, yet Ranking's capping effect forces his exit by Week 8. By contrast, Billy Ray Cyrus (S4) and Bristol Palin (S11) held steady mid-to-upper fan bases that survived simple Rank-versus-Percent swaps; only adding a Judges' Save circuit breaker on the Bottom Two accelerated their exits by 3 to 5 weeks.

## Dual-Channel Regression: Measuring the Evaluative Rift

To quantify why judge scores and fan votes systematically diverge on the same contestant, we standardized both metrics into within-season weekly Z-scores and estimated paired linear models:

$$Z_{\text{Judge}} = \beta_0 + \beta_1 \text{Age} + \beta_2 \text{Industry} + \beta_3 \text{Pro} + \epsilon_J$$

$$Z_{\text{Fan}} = \alpha_0 + \alpha_1 \text{Age} + \alpha_2 \text{Industry} + \alpha_3 \text{Pro} + \epsilon_F$$

Comparing $\Delta_k = \alpha_k - \beta_k$ exposes three distinct axes of disagreement (dumbbell plot below):

![Dual-channel evaluative rift dumbbell plot comparing judge baselines and fan shifts (Original Paper Figure 9)](/images/mcm-2026-c/fig9_evaluative_rift.png)

Age creates the sharpest demographic divide. Judges apply a statistically significant negative penalty ($\beta_{\text{Age}} = -0.030, p < 0.001$), lowering standardized judge scores by `0.30` standard deviations per additional decade as explosive power and flexibility decline. Fan votes show no statistically significant age penalty ($\alpha_{\text{Age}} \approx 0, p > 0.05$), producing a `+0.32` fan-minus-judge shift per decade that reflects narrative appeal over biomechanics.

Industry effects diverge cleanly relative to the Actor baseline. Host/Media contestants suffer the steepest judge penalty ($\beta = -0.29$), partially offset by a `+0.24` fan shift. Athletes receive sub-par judge averages ($\beta = -0.17$) paired with a `+0.27` populist fan shift, while Reality TV personalities gain a `+0.30` fan shift, explaining why former NFL and NBA players routinely outlast stronger technical dancers.

Professional partners split into two statistical archetypes. Technical drivers led by Derek Hough generate the single largest judge score premium in the dataset ($\beta_{\text{Pro}} = +0.82$), accompanied by a `-0.77` relative shift on the fan channel (Sasha Farber shows a similar pattern at `+0.35` judge baseline and `-0.13` fan shift). Conversely, partners such as Emma Slater (`-0.10` judge, `+0.47` fan shift) and Keo Motsepe (`-0.08` judge, `+0.36` fan shift) excel at sustaining lower-scoring celebrities through audience connection.

## Tri-Tiered Safety Net (TTSN) and Sensitivity Checks

No single formula resolves the competing objectives of reality television: technical meritocracy, democratic fan participation, and dramatic tension. Even a hybrid "Ranking + Judges' Save" remains purely reactive: extreme fan voting can keep a weak dancer completely out of the Bottom Two, while an unlucky tie can still eliminate the night's strongest dancer.

We proposed the Tri-Tiered Safety Net (TTSN) to replace reactive patches with three sequential filters:

1. Tier 1, Golden Ticket (Pre-Emptive Immunity): the weekly #1 judge scorer advances automatically, preventing shock eliminations like S27 W8 Juan Pablo Di Pace before fan variance enters the calculation.
2. Tier 2, Integrated Ranking ($S = R_J + R_F$): remaining contestants are combined via discrete ranks, applying the capping effect so fan votes matter without allowing viral outliers to override every technical gap.
3. Tier 3, Judges' Dance-Off Duel (Circuit Breaker): the Bottom Two compete in a live tiebreaker adjudicated exclusively by the panel, with fan votes voided for the final cut.

![Tri-Tiered Safety Net decision pyramid diagram (Original Paper Figure 11)](/images/mcm-2026-c/fig11_ttsn_pyramid.png)

Historical backtesting (summarized in the Section 2 table) confirms targeted regulation without flattening entertainment value. Under TTSN, Bobby Bones is forced into the Bottom Two and eliminated in Week 9 before claiming the title, while Jerry Rice advances through Week 7, preserving audience engagement before exiting prior to the finale. Bristol Palin and Bill Engvall are intercepted in Weeks 5 and 6 respectively.

To verify that inferred rankings are not artifacts of the temporal smoothing prior, we re-ran CMETP across $\tau \in \{0.05, 0.10, 0.20\}$. Larger $\tau$ allows sharper week-to-week vote swings while smaller $\tau$ enforces stronger inertia, yet pairwise Kendall rank correlation remains `0.966` between $\tau = 0.10$ and $\tau = 0.20$, and `0.690` to `0.733` against the heavily damped $\tau = 0.05$ setting:

![Sensitivity of vote trajectories and Kendall rank correlation to temporal smoothing parameter tau (Original Paper Figure 13)](/images/mcm-2026-c/fig13_sensitivity.png)

The primary limitation of CMETP is its static fan-base inertia assumption. While the log-space random walk tracks steady popularity trajectories accurately, it cannot anticipate abrupt viral vote spikes driven by off-show social media surges without external covariates. Integrating weekly social engagement streams into the transition prior would address transient momentum shocks directly.
