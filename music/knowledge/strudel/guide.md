# Strudel

按函数名或别名搜索 strudel/functions.jsonl，每行含一个函数的签名、用途、用法示例与已知限制。原始参数和注释在 strudel/jsdoc.jsonl。主题详解在 strudel/topics.md。

多声部作品可用一个顶层 stack，每个参数用稳定的 /* @layer name */ 标明声部，便于网页逐层识别。也可以每轨单写一条 $:，避免与裸 pattern 混用。多个并列的裸 pattern 只播放最后一个。下面演示如何把速度和两条声部分开，音高与节奏按作品选择。

~~~js
setcpm(24)
stack(
  /* @layer keys */ note("e4 ~ g4 b4").s("triangle").gain(.25),
  /* @layer bass */ note("c2 g2").s("sine").gain(.32)
)
~~~

一个 mini 字符串通常占一轮，增加步数会变密。让每个 cycle 对应一个 4/4 小节时，CPM = BPM / 4。用 nova inspect 查看实际触发的音色、起音和音长，注意报告中的检查范围。
