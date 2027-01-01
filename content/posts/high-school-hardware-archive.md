---
title: "From a 6-Stage Coilgun to a Jetson Nano Gateway: Three Hardware Builds from High School"
date: 2027-01-01T17:10:00+08:00
draft: false
tags: ["hardware", "coilgun", "esp32", "jetson-nano", "maker"]
cover: "/images/early-hardware/reuleaux-balanced-night.jpg"
summary: "An archive of photos and test clips from 2021 to 2022 documenting three hands-on builds from my middle-to-high school years: a 6-stage optically triggered coilgun, a Reuleaux triangle reaction-wheel self-balancing robot, and a 24/7 Jetson Nano QQ bot gateway."
---

While digging through an old archive on my phone, I came across a folder of photos and short clips taken between the summer after middle school (2021) and my second year of high school (2022). Back then I knew nothing about LLM inference or large-scale systems; I just liked ordering components, soldering boards, tuning control loops, and watching static hardware come alive.

Rather than leaving these snapshots scattered in a zip file, I organized the clearest photos and two short clips here as a chronological maker archive.

## Summer 2021: A 6-Stage Optically Triggered Coilgun

Right after my high school entrance exams in July 2021, I spent a little over a week building a six-stage electromagnetic coilgun at home. A ZVS high-voltage boost module charged six banks of electrolytic capacitors, each wired to an acceleration coil wound along the barrel. Infrared photo-interrupters between stages detected the ferromagnetic projectile as it passed and triggered the next stage's SCR discharge.

During the early breadboard-and-flywire phase, all six stages, charging rails, optical sensors, and the boost converter were sprawled across the floor. Each stage behaved fine in isolation, yet wiring them onto a shared bus immediately introduced cross-talk and uneven charging.

![Early flywire layout of the six-stage coils and capacitor bank](/images/early-hardware/coilgun-early-wiring.jpg)

Because parallel high-voltage banks rarely climb at the exact same rate, I wired a dedicated three-digit LED voltmeter to every stage so I could monitor voltages climbing into the 220–280 V range in real time. High-voltage capacitors leave no margin for carelessness, so I later added a miniature circuit breaker on the main power input and made a strict habit of verifying full discharge before touching the soldering iron.

![Per-stage digital voltmeters reading 223 V and 283 V during charging](/images/early-hardware/coilgun-voltage-meters.jpg)

After re-routing and bundling the power and trigger harnesses, the six-stage assembly finally took shape: six voltmeters lined up neatly along the barrel, the ZVS booster at the front, and the circuit breaker controlling main power.

![Top-down view of the assembled six-stage coilgun after cable management](/images/early-hardware/coilgun-assembled.jpg)

![Close-up of the six-channel voltmeter row, ZVS boost converter, and barrel front](/images/early-hardware/coilgun-front-detail.jpg)

Two short test clips survived from that summer. The first shows flipping the main circuit breaker to energize the six-stage charging bank as the voltmeters light up one by one; the second tests the ZVS booster and relay switching response.

<video controls preload="metadata" playsinline style="width:100%;max-width:720px;border-radius:10px;display:block;margin:1.25rem auto;">
  <source src="/images/early-hardware/coilgun-poweron.mp4" type="video/mp4">
</video>

<video controls preload="metadata" playsinline style="width:100%;max-width:720px;border-radius:10px;display:block;margin:1.25rem auto;">
  <source src="/images/early-hardware/coilgun-zvs-test.mp4" type="video/mp4">
</video>

## Summer 2022: Replicating the Reuleaux Triangle Self-Balancing Robot

In the summer after tenth grade, I came across an open-source Reuleaux triangle self-balancing robot powered by a single reaction wheel. Balancing a triangle on one vertex purely through angular momentum transfer looked fascinating, so I ordered the full BOM from LCSC and built one from scratch.

![LCSC component bags laid out on the cutting mat before assembly](/images/early-hardware/reuleaux-bom.jpg)

Most days went to summer homework, and the evenings belonged to the soldering iron. One photo shows an ESP32-WROOM-32 module resting right on top of my high school thermochemistry workbook—an accurate snapshot of that summer.

![ESP32-WROOM-32 module sitting on a high school chemistry workbook](/images/early-hardware/reuleaux-esp32-chem.jpg)

The controller, IMU, and motor driver lived on two Reuleaux-shaped PCBs packed with 0603 passives and fine-pitch ICs. I applied solder paste, placed the SMD parts, reflowed the boards on a hotplate, and touched up stubborn bridges under magnification until both boards powered up cleanly.

![Reflowed double-sided Reuleaux triangle PCBs](/images/early-hardware/reuleaux-pcb-solder.jpg)

Brass standoffs joined the two PCBs around a brushless motor and metal flywheel. From the side profile, center-of-gravity alignment, flywheel concentricity, and mechanical clearance all directly governed how much balance margin the controller had to work with.

![Side view of the brushless reaction wheel and brass-standoff dual-PCB assembly](/images/early-hardware/reuleaux-side-motor.jpg)

Getting the hardware to boot was only half the job. After flashing the firmware, I connected to the Wi-Fi telemetry tool and spent several evenings watching live tilt-angle, angular-velocity, and wheel-speed plots while tuning the cascaded PID loops. Too much proportional gain caused high-frequency oscillation; too little velocity damping let the robot drift and tip over.

![Tuning cascaded PID gains with live Wi-Fi telemetry waveforms](/images/early-hardware/reuleaux-pid-tuning.jpg)

Once the gains converged, setting the robot gently onto a single vertex let the reaction wheel spin up and hold it upright on its own. Turning off the desk lamp and watching the onboard RGB ring glow while the triangle balanced effortlessly made every late night worthwhile.

![Reuleaux triangle balancing on a single vertex in daylight](/images/early-hardware/reuleaux-balanced-day.jpg)

![Balancing in the dark with the onboard RGB LED ring illuminated](/images/early-hardware/reuleaux-balanced-night.jpg)

## 2022: Running a 24/7 QQ Chatbot Gateway on a Jetson Nano

Around the same period, I picked up an NVIDIA Jetson Nano. With a quad-core ARM CPU, gigabit Ethernet, a large passive heatsink, and a power draw of only a few watts, it made an ideal always-on home micro-server.

![NVIDIA Jetson Nano wired up on the desk with its passive heatsink and Ethernet](/images/early-hardware/jetson-board.jpg)

I installed Ubuntu and deployed a QQ chatbot gateway powered by Mirai Console Loader (`mcl`). At the bottom sat `mirai-core` maintaining the protocol session, paired with `mirai-api-http` exposing HTTP and WebSocket endpoints, and a stack of plugins (`chat-command`, `meme-helper`, conversational bots, and group management utilities) on top. That project was my first real introduction to Linux terminal operations—resolving dependency checksum mismatches, untangling plugin version conflicts, and managing permission trees from logs.

![Mirai Console Loader verifying and starting mirai-core, mirai-api-http, and plugins on Ubuntu](/images/early-hardware/jetson-mirai-mcl.jpg)

![Configuring the Mirai plugin permission tree and group commands in the terminal](/images/early-hardware/jetson-mirai-perms.jpg)

Once the service stayed stable, I perched the Jetson Nano on top of my desktop PC tower with Ethernet and dedicated power, unplugged the monitor, and maintained it headlessly over SSH. It was the first time I experienced the quiet satisfaction of running an always-on Linux node at home.

![Jetson Nano running headless 24/7 on top of the desktop PC case](/images/early-hardware/jetson-home-server.jpg)

## Looking Back

Looking at these three projects together—high-voltage pulse circuitry, closed-loop electromechanical control, and a headless Linux service gateway—there was no grand roadmap at the time, just curiosity. Today I work on LLM inference systems and low-level performance debugging, and while the software stack has changed completely, the instinct to inspect waveforms, read raw logs, and isolate root causes step by step traces straight back to those afternoons in high school.
