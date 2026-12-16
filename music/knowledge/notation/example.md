# 写谱

精确复现给定音符或协调多声部时，乐谱能保留时值关系。ABC 语法见 notation/abc.md。下面示范两个文件如何对齐同一小节。

melody.abc

~~~abc
M:4/4
L:1/8
Q:1/4=96
K:C
V:keys sound=triangle gain=0.3
C2 E2 G3 z |
~~~

beat.txt

~~~text
M:4/4
V:kick sound=bd
X... .... x... .... |
~~~

鼓谱每拍一组，格子平分一拍。X 为重音，x 为普通击打，g 为轻击，点表示休止。% 重复上一小节，Z 休止一小节。

网页会话中，按 nova --help 的网页命令将上面的声部交给当前草稿。用 nova score write melody.abc --drums beat.txt 核对两种谱的读数和警告。

独立工程中，nova score compile melody.abc --drums beat.txt --output draft.strudel 生成完整候选稿。两种谱可单独转译。检查警告，比较声部后把需要的部分合入入口文件，保留原有效果与手改。
