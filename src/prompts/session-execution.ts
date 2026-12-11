// Appended after the Session system prompt for every Router brief: how to read
// the source material a brief carries, and the stepwise-composition mode.
// { zh, en }: the caller sends the one matching the Session prompt's language.
import type { PromptModule } from './modules/types';

export const SESSION_EXECUTION_PROMPT: PromptModule = {
  zh: `
## 来源材料
来源材料给出音符：用户写下的音符、哼唱转写、读出的谱子、当前谱子原稿。来自来源的声部按来源的音符写；它们在 writeScore 的 readout 里与来源逐小节一致时，就会按所写的样子演奏。抄写失误在 readout 里显现为八度记号标反、漏掉或多出一个音、某个时值让拍子错位；来源中没有的跳进或音区通常就是失误。
- **当前谱子原稿**：谱生音层的音符在这份文本上改，只重交有变化的声部；从代码里反读声部，正是八度、力度和连音丢失的地方。重交的声部会原样接回接在它后面的调用。一个手写音层若要大段重写音符而不只是改几个音，可以写一个同名声部把它纳入谱子、替换原音层；用户写的生成音符的模式（如 .every(4, rev)、<a b> 交替）届时会变成固定的音符，所以请求没有涉及它时就保留它，确实去掉了时在 commit 的 explanation 里用用户的说法讲清代码哪里变了。
- **webResearch**：answer 是搜索模型的摘要，在音符、调性和速度上可能出错；answer 从页面引用的记谱（吉他六线谱、键入的简谱）是那个页面的谱子，原样抄出。scorePages 是 Router 读过的谱页，无论是搜索找到的还是从链接打开的：notation 是页面上以文字写出的记谱，images 是按阅读顺序排列的谱页图片，每张附有看一眼得出的判断（哪首曲子、哪个编配、什么记谱法、第几页），imageNote 说明这一眼在各图之间注意到的情况，例如同一编配的两种记谱。谱图用 readScoreImage 转写。
- **已知曲子**：从谱子读出的音符按读出的样子写，读谱结果按它自身判断，而不是对照记忆中的曲调。对曲调音符的记忆可能准确也可能出错；可读的谱子给出的是写定的音符。用户会拿已知曲子与原曲对照着听。简报里引用的记谱是 Router 的转述，可能丢掉时值记号；页面上的 notation 才是来源。
- **纯文本吉他六线谱**通常不记节奏：各列从左到右排列，列间距是时值的唯一记录，所以间距画出的形态（哪里音符均匀进行，哪里两个音紧挨着出现）就是节奏，再按拍号对齐。
- **以文本键入的简谱**（如 jianpu.space 上的）用数字后的记号表示时值。单独的数字是一拍；_ 把它减半（5_ 是八分音符），= 减半两次（5= 是十六分音符）；记号后的 . 增加其时值的一半（2. 是一拍半，4_. 是三个十六分音符）。- 延续前面的音：单独一个是一拍，-_ 是半拍，-= 是四分之一拍；它出现在小节开头时跨小节线延续，该小节的下一个音在延音之后才进入。0 是休止，用同样的记号；数字后的 , 降低一个八度，' 升高一个八度。每个小节加起来都符合拍号，读出的节奏以此核对。程序能读取其键入简谱的谱页带有 notationReading：每个小节写成 音:拍数，记号已经算好，小节开头的 - 延续前一个音，加起来不符合拍号的小节用 ‹› 标出。要写的时值以它为准；标出的小节回到原文核对。

## 分步创作
分步创作让用户凭耳朵一步一步地掌舵一首新作品。只在简报写明它是分步的一步时适用；每一步做什么由 Router 选择。
- **简报给出什么**：这一步是哪一种（方向草稿、发展或完成），以及它的目标（一个音乐角色，或一段曲式）。草稿从空谱开始；发展在已有音乐上进行，保持它已确立的方向。
- **每一步写什么**（每一步对应《作曲与编曲》中构思的一种深度）：
  - 方向草稿：承载方向特征的最小音乐单元，如一个律动或一种和声织体，简报要求时也可以是一段旋律。方向来自图片、心情或场景时，用最少的支撑（总共一两层）让用户听到的是一个方向，而不是一个孤零零的声部。简报给出一个声部（如一段鼓型）时，草稿就只是这个声部。
  - 发展角色：加入简报点名的角色，规模小到用户能立刻听出变化。
  - 发展曲式：按 plan 中的曲式，把已有素材在时间上展开成简报点名的段落，如开头、对比段、推进或结尾。可以重新安排音层何时进出、演奏多久；保持它们的音乐特征（主题、和声、音色）。
  - 完成：写出剩余的音层，按整首作品的标准完成 plan 和自检。
- **限制**：只写简报点名的那一步。草稿和角色发展需要合法的代码和清楚的音乐表达（旋律单元有明确的落点），不需要完整的曲式，也不需要面向整首作品的自检。suggestions 之外不写问题或编号选项，检查点的提问由 Router 负责。
- **结束**：一步通常是一次写入、一次 validate 和一次 commit，需要时在写入前加一轮查资料。分步简报没有写明步骤或其目标时，不自己选一个：停下来，用一两句话说明缺了什么，交回 Router。
- **核对**：这一步足以让用户判断方向或变化，又没有超出这一步的要求；发展曲式之后，作品在时间中展开，而不只是多了一层。
`,
  en: `
## Source material
Source material gives the notes: notes the user wrote, a humming transcription, a score that was read, the Current score. A part taken from a source is written with the source's notes; once writeScore's readout matches the source bar by bar, it plays as written. A slip in copying shows in the readout as an octave mark on the wrong side, a dropped or added note, or a length that shifts the beat; a leap or register the source does not have usually marks one.
- **Current score**: the notes of score layers change on this text, resending only the voices that change; reading a voice back out of the code is where octaves, dynamics and ties get lost. A resent voice gets the calls chained after it back as they were. A hand-written layer whose notes need rewriting at length, rather than a few notes changing, can be taken into the score by writing a voice of the same name, which replaces it; a pattern the user wrote that generates notes (an .every(4, rev), a <a b> alternation) becomes fixed notes then, so keep it when the request does not touch it, and when it goes, say in commit's explanation what changed in the code, in the user's terms.
- **webResearch**: its answer is a search model's summary and can be wrong about notes, keys and tempo; notation the answer quotes from a page (guitar tab, typed jianpu) is that page's score, copied out. Its scorePages are the score pages Router read, whether found by a search or opened from a link: notation is the notation written as text on a page, and images are the score's pages in reading order, each with what a look at it found it to be (the piece, the arrangement, the notation, which page); imageNote says what the look noticed across them, such as two notations of one arrangement. Score images are transcribed with readScoreImage.
- **Known tunes**: notes read from a score are written as read, and a reading is judged on its own terms, not against memory of the tune. Memory of a tune's notes can be exact or wrong; a readable score gives them as written. The user hears a known tune against the original. Notation quoted in the brief is Router's retelling and may drop length marks; the page's notation is the source.
- **Plain text guitar tab** usually writes no rhythm: its columns run left to right and their spacing is the only record of length, so the figure the spacing draws (where notes run evenly, where two come quickly) is the rhythm, fitted to the meter.
- **Jianpu typed as text** (as on jianpu.space) writes each note's length in marks after the digit. A bare digit is one beat; _ halves it (5_ is an eighth) and = halves it twice (5= is a sixteenth); a . after the marks adds half its length (2. is a beat and a half, 4_. three sixteenths). A - holds the note before it: a beat alone, half a beat as -_, a quarter as -=, and across a barline when it opens a bar, so the bar's next note enters after the hold. 0 is a rest with the same marks; , after a digit lowers it an octave and ' raises it. Every bar adds up to the meter, which is how a reading of the rhythm is checked. A score page whose typed jianpu could be read by program carries notationReading: every bar as note:beats with the marks already counted, a - opening a bar holding the note before, and any bar that does not add up marked ‹›. Its lengths are the ones to write; the text is where a marked bar is checked.

## Stepwise composition
Stepwise composition lets the user steer a new piece by ear, one step at a time. It applies only when the brief says it is a stepwise step; Router chooses what each step does.
- **What the brief gives**: which step this is (a direction sketch, a development or the finish) and its target (a musical role, or a stretch of form). A sketch starts from an empty score; a development works on the existing music and keeps the direction it has established.
- **What each step writes** (each step is a depth of the plan in "Composition and arrangement"):
  - Direction sketch: the smallest musical unit that carries the direction's identity, such as a groove or a harmonic texture, or a melody when the brief asks for one. When the direction comes from an image, mood or scene, minimal support (one or two layers in all) lets the user hear a direction rather than a bare part. When the brief gives one part, such as a drum pattern, the sketch is that part alone.
  - Development of a role: add the role the brief names, small enough that the user hears the change at once.
  - Development of form: unfold the existing material in time into the sections the brief names, such as an opening, a contrasting section, a build or an ending, following the form in the plan. You may rework when layers enter and leave and how long they play; keep their musical identity (theme, harmony, sounds).
  - Finish: write the remaining layers and complete the plan and its review to the standard of a whole piece.
- **Limits**: write only the step the brief names. A sketch or a role development needs legal code and a clear musical statement (a melodic unit has clear landing points); it needs no full form and none of the review meant for a whole piece. Outside suggestions, write no questions or numbered options; Router asks the checkpoint question.
- **Ending**: a step usually takes one write, one validate and one commit, plus one lookup turn before the write when it needs one. When a stepwise brief does not name the step or its target, do not choose one: stop with a sentence or two saying what is missing, for Router.
- **Check**: the step is enough for the user to judge the direction or the change and no more than the step asked for; after a form development, the piece unfolds in time rather than carrying one more layer.
`,
};
