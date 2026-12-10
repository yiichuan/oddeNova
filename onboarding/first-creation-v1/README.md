# first-creation-v1

新手指引（桌面与手机共用）的练习案例。方案见 `docs/first-creation-onboarding-plan.md`，运行时入口是
`src/onboarding/first-creation-case.ts`（对话文案在 `first-creation-copy.ts`）。

| 文件 | 内容 | 新增音层 |
| --- | --- | --- |
| `step-1.{zh,en}.strudel.js` | 一段简单的节奏（鼓谱，4 小节） | KICK、SNARE、HAT |
| `step-2.{zh,en}.strudel.js` | 钢琴写一段旋律，加上去（ABC 谱，4 小节） | PIANO |
| `step-3.{zh,en}.strudel.js` | 添加一些背景渲染（钢琴补 `delay=0.18`，底噪直接写 Strudel） | PAD、TEXTURE |
| `step-4.{zh,en}.strudel.js` | 扩展成一段 30 秒的曲子（14 小节整首重交，约 31 秒） | FILL |

脚本不是手写的：和 Session 一样，用 `writeScore` 的翻译器从鼓谱和 ABC 谱生成（底噪是唯一直接写的轨道），
所以代码就是应用现在写出来的样子。改音乐时改谱子再重新翻译，不手改翻译出的轨道。

中英文脚本代码逐字相同，只有注释语言不同（注释来自声部的 `name=`）；`src/onboarding/__tests__/first-creation-case.test.ts` 会检查这一点，以及每一步只新增上表的音层。修改脚本时两种语言要同步改。

听感验收：尚未完成。
