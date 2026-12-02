// 嘻哈与 Trap / Hip hop & trap 的范例谱子（第 3 层：给作曲学手法，不照抄音符）。
//
// 每首一项，styleGuide 会连同风格卡一起返回。写法：
// - abc：完整的 ABC 谱子，写法与 writeScore 相同（T/M/L/Q/K 头部，每个声部一行
//   `V:音层名 sound=音色 gain=0到1 name="说明"`）。测试会把每首翻译一遍，翻译不了会报错。
// - notes：几行作曲注解，说明这首值得学什么：动机（音程轮廓、节奏型）、每个乐句或
//   段落拿它做了什么（原样、模进、变奏、裁截、再现……）、和声与换和弦的快慢、
//   律动和伴奏怎样落在谱子上。
// - 篇幅以 8–16 小节为宜：够看清手法，又不会占满上下文。
//
// 示例结构（填写时去掉注释）：
// {
//   title: '…',
//   notes: '动机：…；第 5 小节…；和声…',
//   abc: String.raw`T:…
// M:4/4
// L:1/8
// Q:1/4=80
// K:C
// V:RH sound=gm_piano gain=0.8 name="右手旋律"
// …`,
// },

import type { StyleExemplar } from '../types';

const exemplars: StyleExemplar[] = [];

export default exemplars;
