---
name: sound-design
description: 设计合成器和原声乐器的音头、包络、滤波、空间与混音，分析音频问题。
---

# 音色设计

根据声部的前后位置和音符间距选择包络。长尾音能连接稀疏的音符，在快速低声部中却容易掩盖下一次起音。参数与引擎默认行为见 references/tone.md。

nova render --seconds 12 --output check.wav 可渲染开头片段，nova analyze check.wav 可复查。RMS 是数字电平，满幅样本提示可能削波。静音按 4096 帧窗口 RMS 低于 −60 dBFS 统计。低、中、高频能量以 250 Hz 和 4 kHz 分界。对照同一片段修改前后的数值判断问题，保留作品需要的动态。
