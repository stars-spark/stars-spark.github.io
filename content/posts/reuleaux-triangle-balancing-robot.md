---
title: "Summer 2022 Build Log: Replicating the Reuleaux Triangle Self-Balancing Robot"
date: 2022-07-20T22:00:00+08:00
draft: false
tags: ["hardware", "esp32", "pid-control", "robotics", "maker"]
cover: "/images/early-hardware/reuleaux-balanced-night.jpg"
summary: "Build log from July 2022 replicating an open-source Reuleaux triangle reaction-wheel self-balancing robot: LCSC BOM sourcing, hotplate SMD reflow, brushless flywheel assembly, and cascaded PID tuning over Wi-Fi telemetry."
---

During the summer after tenth grade in 2022, I came across the open-source Reuleaux triangle self-balancing robot by 45coll on Bilibili. Holding a triangle upright on one vertex purely through angular momentum transfer looked fascinating, so I ordered the full BOM from LCSC and built one from scratch.

This build followed the open-source hardware and firmware ecosystem active in 2022:

- Schematics and PCB layout: [45coll on OSHWHub](https://oshwhub.com/45coll) (Self-Balancing Reuleaux Triangle project).
- ESP32 firmware and Wi-Fi tuning host: [coll45/foc](https://gitee.com/coll45/foc).
- Brushless motor FOC library: [simplefoc/Arduino-FOC](https://github.com/simplefoc/Arduino-FOC).

## Sourcing Parts and Desk-Side SMD Reflow

Once the LCSC packages arrived, component bags covered the entire cutting mat. Days went to high school summer homework and evenings belonged to the soldering iron—one photo caught an ESP32-WROOM-32 module resting right on top of my thermochemistry workbook.

![LCSC component bags laid out on the cutting mat before assembly](/images/early-hardware/reuleaux-bom.jpg)

![ESP32-WROOM-32 module sitting on a high school chemistry workbook](/images/early-hardware/reuleaux-esp32-chem.jpg)

The microcontroller, IMU, and motor driver sat on two Reuleaux-shaped PCBs packed with 0603 passives and fine-pitch ICs. I applied solder paste, placed the SMD components by hand, reflowed both boards on a hotplate, and touched up stubborn bridges under magnification until power-on checks passed cleanly.

![Reflowed double-sided Reuleaux triangle PCBs](/images/early-hardware/reuleaux-pcb-solder.jpg)

## Reaction-Wheel Mechanical Assembly

Brass standoffs joined the two PCBs around a brushless motor and metal flywheel. From the side profile, center-of-gravity alignment, flywheel concentricity, and mechanical clearance all directly governed the available balance margin—any slight eccentricity introduced vibration during rapid torque reversals.

![Side view of the brushless reaction wheel and brass-standoff dual-PCB assembly](/images/early-hardware/reuleaux-side-motor.jpg)

## Wi-Fi Telemetry Tuning and First Balance

Getting the hardware to boot was only half the work. After flashing the SimpleFOC-based firmware, I connected to the Wi-Fi telemetry interface and spent several evenings watching live tilt-angle, angular-velocity, and wheel-speed plots while tuning the LQR state-feedback gains, velocity-loop PI parameters, and swing-up voltage. Too much angle gain triggered high-frequency jitter; too little velocity damping let the robot drift and tip over.

![Tuning LQR and velocity-loop gains with live Wi-Fi telemetry waveforms](/images/early-hardware/reuleaux-pid-tuning.jpg)

Once the gains converged, setting the robot gently onto a single vertex let the reaction wheel spin up and hold it upright on its own. Turning off the desk lamp and watching the onboard RGB ring glow while the triangle balanced cleanly made every late night worthwhile.

![Reuleaux triangle balancing on a single vertex in daylight](/images/early-hardware/reuleaux-balanced-day.jpg)

![Balancing in the dark with the onboard RGB LED ring illuminated](/images/early-hardware/reuleaux-balanced-night.jpg)
