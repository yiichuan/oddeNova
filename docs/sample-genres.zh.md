# 音色库曲风索引

按编曲选样需求分组。曲风名称后的数量按变体统计，同一音色可以参与多种曲风。代表声部按这次发布的推荐汇总，曲风筛选使用精确 ID。

曲风依据来自乐器和奏法、听感标注、频谱和默认包络。对每个风格优先匹配常用声部，再按明暗、质感、起音、持续能力和空间感筛选。曲风为选样建议。传统乐器缺失时，部分推荐只提供近似的配器颜色。

每个变体的实际推荐、声部和理由见 [genres.json](../public/sample-annotations/genres.json)。[曲风目录](../src/agent/styles/catalog.ts) 提供中英文名称和搜索别名。

## 流行与唱作 / Pop

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 流行 / Pop | `pop` | 131 | 节拍底鼓、圆润底鼓、军鼓反拍、明亮钢琴切分、切分伴奏、吉他和弦 |
| 华语流行 / Mandopop | `mandopop` | 30 | 钢琴声部、管弦声部、拨弦伴奏、切分电钢 |
| 粤语流行 / Cantopop | `cantopop` | 78 | 铃音电钢点缀、柔和电钢和声、切分电钢、管乐答句、管弦声部、切分伴奏 |
| 日本流行 / J-pop | `j-pop` | 107 | 明亮钢琴切分、钢琴声部、贝斯线、军鼓反拍、管弦声部 |
| 韩国流行 / K-pop | `k-pop` | 94 | 拍手反拍、合成低音、人声切片、合成旋律 |
| 城市流行 / City pop | `city-pop` | 174 | 贝斯线、切分电钢、切分伴奏、管乐答句、圆润底鼓、拍手反拍、高频细分、鼓组过门、军鼓反拍、节拍底鼓 |
| 合成流行 / Synth-pop | `synth-pop` | 130 | 圆润底鼓、拍手反拍、高频细分、鼓组过门、军鼓反拍、节拍底鼓、合成低音、持续和声、切分打击、合成旋律 |
| 舞曲流行 / Dance-pop | `dance-pop` | 20 | 节拍底鼓、拍手反拍、合成旋律 |
| 电子流行 / Electropop | `electropop` | 229 | 切分打击、分拍和弦、合成旋律、合成主奏、鼓组过门、金属重音 |
| 独立流行 / Indie pop | `indie-pop` | 13 | 切分伴奏、军鼓反拍、钢琴声部 |
| 卧室流行 / Bedroom pop | `bedroom-pop` | 11 | 柔和电钢和声、吉他和弦、底噪纹理 |
| 梦幻流行 / Dream pop | `dream-pop` | 56 | 持续和声、高音点缀、吉他泛音、弓拉泛音层、切分伴奏 |
| 艺术流行 / Art pop | `art-pop` | 87 | 拨弦式分解、人声切片、管弦声部 |
| 超流行 / Hyperpop | `hyperpop` | 17 | 数字碎拍、数字噪声打击、合成低音、合成旋律 |
| 泡泡糖流行 / Bubblegum pop | `bubblegum-pop` | 149 | 拍手反拍、芯片旋律、自动音型、高音点缀 |
| 室内流行 / Chamber pop | `chamber-pop` | 13 | 管弦声部、拨弦式分解、钢琴声部、柔和钢琴分解 |
| 创作歌手 / Singer-songwriter | `singer-songwriter` | 66 | 拨弦伴奏、钢琴声部、明亮钢琴切分、柔和钢琴分解、民谣旋律 |
| 流行抒情 / Pop ballad | `pop-ballad` | 18 | 钢琴声部、管弦声部、吉他和弦 |
| 德语流行 / Schlager | `schlager` | 17 | 民谣旋律、管乐答句、节拍底鼓、圆润底鼓 |

## 嘻哈与节拍 / Hip hop & beats

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 嘻哈 / Hip hop | `hip-hop` | 354 | 圆润底鼓、节拍底鼓、军鼓反拍、人声切片、碎拍素材、长尾底鼓 |
| 东岸碎鼓 / Boom bap | `boom-bap` | 118 | 军鼓反拍、圆润底鼓、碎拍素材 |
| 陷阱说唱 / Trap | `trap` | 480 | 长尾底鼓、圆润底鼓、高频细分、合成低音、次低音、军鼓反拍 |
| 钻头说唱 / Drill | `drill` | 114 | 合成低音、敲击切分、管弦声部、高频细分、军鼓反拍 |
| 英式钻头 / UK drill | `uk-drill` | 15 | 长尾底鼓、钢琴声部、高频细分 |
| 云雾说唱 / Cloud rap | `cloud-rap` | 19 | 持续和声、人声切片、合成低音 |
| 冯克 / Phonk | `phonk` | 15 | 金属重音、圆润底鼓、节拍底鼓、人声切片 |
| 漂移冯克 / Drift phonk | `drift-phonk` | 24 | 金属重音、合成低音、圆润底鼓、下滑底鼓 |
| 西岸放克说唱 / G-funk | `g-funk` | 33 | 高音吹管旋律、合成低音、拍手反拍 |
| 爵士说唱 / Jazz rap | `jazz-rap` | 19 | 贝斯线、切分电钢、柔和电钢和声、军鼓反拍、管乐答句 |
| 低保真嘻哈 / Lo-fi hip hop | `lofi` | 154 | 底噪纹理、长尾底鼓、圆润底鼓、节拍底鼓、柔和电钢和声、军鼓反拍、明亮钢琴切分、钢琴声部 |
| 轻松嘻哈 / Chillhop | `chillhop` | 78 | 颤音琴旋律、钢琴声部、军鼓反拍 |
| 迷幻嘻哈 / Trip hop | `trip-hop` | 25 | 鼓组片段、碎拍素材、持续和声、军鼓反拍 |
| 器乐嘻哈 / Instrumental hip hop | `instrumental-hip-hop` | 16 | 碎拍素材、圆润底鼓、拨弦式分解 |
| 唱盘主义 / Turntablism | `turntablism` | 57 | 碎拍素材、人声切片、电子纹理 |
| 英伦街头电子 / Grime | `grime` | 183 | 切分打击、分拍和弦、合成旋律、合成低音、芯片旋律 |
| 泽西俱乐部 / Jersey club | `jersey-club` | 254 | 人声切片、节拍底鼓、圆润底鼓、敲击切分、切分打击 |
| 芝加哥快步 / Footwork | `footwork` | 70 | 碎拍素材、节拍底鼓、圆润底鼓、切分打击 |
| 狂躁说唱 / Rage rap | `rage-rap` | 17 | 合成主奏、合成低音、高频细分 |

## 节奏布鲁斯与灵魂 / R&B & soul

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 当代节奏布鲁斯 / Contemporary R&B | `rnb` | 18 | 柔和电钢和声、贝斯线、拍手反拍 |
| 新灵魂 / Neo soul | `neo-soul` | 36 | 切分电钢、柔和电钢和声、切分伴奏、贝斯线、鼓组过门 |
| 灵魂乐 / Soul | `soul` | 22 | 风琴和声、管乐答句、贝斯线、切分电钢 |
| 摩城灵魂 / Motown | `motown` | 57 | 高频细分、管乐答句、切分伴奏 |
| 放克 / Funk | `funk` | 101 | 贝斯线、切分伴奏、军鼓反拍 |
| 迷幻放克 / P-funk | `p-funk` | 26 | 合成低音、失真吉他动机、切分伴奏 |
| 迪斯科 / Disco | `disco` | 128 | 高频细分、管弦声部、贝斯线、节拍底鼓、圆润底鼓 |
| 新迪斯科 / Nu disco | `nu-disco` | 139 | 高频细分、切分伴奏、合成低音 |
| 后迪斯科 / Boogie | `boogie` | 173 | 切分电钢、铃音电钢点缀、圆润底鼓、拍手反拍、高频细分、鼓组过门、军鼓反拍、节拍底鼓、贝斯线 |
| 柔情灵魂 / Quiet storm | `quiet-storm` | 47 | 柔和电钢和声、管乐答句、贝斯线 |
| 新杰克摇摆 / New jack swing | `new-jack-swing` | 247 | 高频细分、鼓组过门、圆润底鼓、拍手反拍、军鼓反拍、切分打击、分拍和弦、合成旋律 |
| 福音 / Gospel | `gospel` | 24 | 分拍和弦、持续和声、风琴和声、柔和钢琴分解、钢琴声部 |
| 嘟哇 / Doo-wop | `doo-wop` | 15 | 分拍和弦、持续和声、贝斯线、拍手反拍 |
| 另类节奏布鲁斯 / Alternative R&B | `alternative-rnb` | 165 | 持续和声、人声切片、合成低音 |

## 爵士与蓝调 / Jazz & blues

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 爵士 / Jazz | `jazz` | 154 | 贝斯线、叮叮镲律动、钢琴声部、柔和钢琴分解、管乐答句、吉他和弦 |
| 摇摆爵士 / Swing | `swing` | 69 | 叮叮镲律动、贝斯线、管乐答句 |
| 比波普 / Bebop | `bebop` | 95 | 管乐答句、叮叮镲律动、钢琴声部 |
| 冷爵士 / Cool jazz | `cool-jazz` | 64 | 管乐答句、军鼓反拍、吉他和弦 |
| 硬波普 / Hard bop | `hard-bop` | 17 | 管乐答句、钢琴声部、贝斯线 |
| 调式爵士 / Modal jazz | `modal-jazz` | 14 | 贝斯线、叮叮镲律动、管乐答句 |
| 自由爵士 / Free jazz | `free-jazz` | 62 | 管弦声部、段落重音、军鼓反拍、鼓组过门 |
| 大乐队爵士 / Big band | `big-band` | 17 | 管乐答句、军鼓反拍、鼓组过门 |
| 吉普赛爵士 / Gypsy jazz | `gypsy-jazz` | 30 | 拨弦伴奏、民谣旋律、管弦声部、贝斯线 |
| 融合爵士 / Jazz fusion | `jazz-fusion` | 12 | 贝斯线、切分电钢、合成旋律 |
| 柔顺爵士 / Smooth jazz | `smooth-jazz` | 81 | 管乐答句、柔和电钢和声、切分电钢、贝斯线 |
| 酸爵士 / Acid jazz | `acid-jazz` | 38 | 切分伴奏、风琴和声、鼓组片段、碎拍素材、切分电钢、铃音电钢点缀 |
| 拉丁爵士 / Latin jazz | `latin-jazz` | 15 | 康加鼓切分、手打切分、管乐答句、钢琴声部 |
| 迪克西兰 / Dixieland | `dixieland` | 15 | 管弦声部、民谣旋律、管乐答句 |
| 灵魂爵士 / Soul jazz | `soul-jazz` | 60 | 风琴和声、吉他和弦、管乐答句 |
| 爵士抒情 / Jazz ballad | `jazz-ballad` | 83 | 管乐答句、钢琴声部、颤音琴旋律 |
| 蓝调 / Blues | `blues` | 87 | 民谣旋律、切分伴奏、贝斯线、吉他和弦 |
| 三角洲蓝调 / Delta blues | `delta-blues` | 98 | 拨弦伴奏、民谣旋律、切分打击 |
| 芝加哥蓝调 / Chicago blues | `chicago-blues` | 59 | 失真吉他动机、民谣旋律、风琴和声 |
| 蓝调摇滚 / Blues rock | `blues-rock` | 15 | 失真吉他动机、风琴和声、军鼓反拍 |
| 拉格泰姆 / Ragtime | `ragtime` | 27 | 明亮钢琴切分、钢琴声部、贝斯线 |

## 摇滚与独立 / Rock & alternative

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 摇滚 / Rock | `rock` | 61 | 失真吉他动机、军鼓反拍、贝斯线 |
| 经典摇滚 / Classic rock | `classic-rock` | 15 | 失真吉他动机、风琴和声、鼓组过门 |
| 硬摇滚 / Hard rock | `hard-rock` | 145 | 失真吉他动机、节拍底鼓、电子镲重音、镲片重音 |
| 另类摇滚 / Alternative rock | `alternative-rock` | 47 | 失真吉他动机、军鼓反拍、贝斯线 |
| 独立摇滚 / Indie rock | `indie-rock` | 137 | 切分伴奏、军鼓反拍、鼓组过门、贝斯线 |
| 车库摇滚 / Garage rock | `garage-rock` | 20 | 失真吉他动机、军鼓反拍、切分打击 |
| 迷幻摇滚 / Psychedelic rock | `psychedelic-rock` | 13 | 风琴和声、拨弦式分解、失真吉他动机 |
| 前卫摇滚 / Progressive rock | `progressive-rock` | 68 | 合成旋律、风琴和声、鼓组过门 |
| 后摇 / Post rock | `post-rock` | 59 | 切分伴奏、段落重音、失真吉他动机 |
| 数学摇滚 / Math rock | `math-rock` | 71 | 切分伴奏、敲击切分、鼓组过门、贝斯线 |
| 冲浪摇滚 / Surf rock | `surf-rock` | 10 | 切分伴奏、鼓组过门 |
| 民谣摇滚 / Folk rock | `folk-rock` | 36 | 拨弦伴奏、民谣旋律、军鼓反拍 |
| 自赏摇滚 / Shoegaze | `shoegaze` | 50 | 失真吉他动机、电子镲重音、镲片重音、高频细分、持续和声 |
| 垃圾摇滚 / Grunge | `grunge` | 20 | 失真吉他动机、军鼓反拍、镲片重音 |
| 英伦流行摇滚 / Britpop | `britpop` | 23 | 民谣旋律、切分伴奏、高频细分 |
| 朋克摇滚 / Punk rock | `punk-rock` | 235 | 失真吉他动机、军鼓反拍、贝斯线 |
| 流行朋克 / Pop punk | `pop-punk` | 244 | 失真吉他动机、军鼓反拍、电子镲重音、镲片重音 |
| 后朋克 / Post punk | `post-punk` | 43 | 贝斯线、合成旋律、分拍和弦、鼓组过门、切分打击 |
| 新浪潮 / New wave | `new-wave` | 53 | 持续和声、分拍和弦、切分伴奏、军鼓反拍、拍手反拍、高频细分 |
| 哥特摇滚 / Gothic rock | `gothic-rock` | 99 | 风琴和声、持续和声、鼓组过门 |
| 情绪摇滚 / Emo | `emo` | 23 | 切分伴奏、失真吉他动机、军鼓反拍 |
| 摇滚乡村 / Rockabilly | `rockabilly` | 9 | 贝斯线、切分伴奏 |
| 德国实验摇滚 / Krautrock | `krautrock` | 83 | 持续和声、鼓组过门、风琴和声 |

## 金属与重型 / Metal & hardcore

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 重金属 / Heavy metal | `heavy-metal` | 100 | 失真吉他动机、节拍底鼓、电子镲重音、镲片重音 |
| 激流金属 / Thrash metal | `thrash-metal` | 12 | 失真吉他动机、节拍底鼓、贝斯线 |
| 死亡金属 / Death metal | `death-metal` | 14 | 失真吉他动机、节拍底鼓、军鼓反拍 |
| 黑金属 / Black metal | `black-metal` | 12 | 失真吉他动机、镲片重音、高频细分、分拍和弦 |
| 厄运金属 / Doom metal | `doom-metal` | 90 | 失真吉他动机、段落重音、风琴和声 |
| 交响金属 / Symphonic metal | `symphonic-metal` | 24 | 分拍和弦、持续和声、管弦声部、失真吉他动机 |
| 前卫金属 / Progressive metal | `progressive-metal` | 15 | 失真吉他动机、鼓组过门、合成旋律 |
| 工业金属 / Industrial metal | `industrial-metal` | 197 | 金属重音、鼓组过门、高频细分、失真吉他动机 |
| 新金属 / Nu metal | `nu-metal` | 15 | 失真吉他动机、碎拍素材、圆润底鼓、节拍底鼓 |
| 金属核 / Metalcore | `metalcore` | 12 | 节拍底鼓、失真吉他动机、军鼓反拍 |
| 硬核朋克 / Hardcore punk | `hardcore-punk` | 135 | 节拍底鼓、失真吉他动机、军鼓反拍 |

## 浩室与俱乐部 / House

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 浩室 / House | `house` | 70 | 圆润底鼓、节拍底鼓、下滑底鼓、高频细分、拍手反拍 |
| 深浩室 / Deep house | `deep-house` | 161 | 圆润底鼓、节拍底鼓、柔和电钢和声、风琴和声、高频细分 |
| 酸浩室 / Acid house | `acid-house` | 136 | 合成低音、合成主奏、高频细分、军鼓反拍、拍手反拍、敲击切分 |
| 科技浩室 / Tech house | `tech-house` | 511 | 节拍底鼓、圆润底鼓、敲击切分、切分打击、高频细分、鼓组过门 |
| 前卫浩室 / Progressive house | `progressive-house` | 12 | 节拍底鼓、圆润底鼓、下滑底鼓、持续和声、分拍和弦、段落重音 |
| 电子浩室 / Electro house | `electro-house` | 25 | 合成低音、圆润底鼓、节拍底鼓、下滑底鼓、合成旋律 |
| 热带浩室 / Tropical house | `tropical-house` | 106 | 有音高的节奏型、高音吹管旋律、拍手反拍 |
| 未来浩室 / Future house | `future-house` | 85 | 切分打击、分拍和弦、合成旋律、合成低音、拍手反拍 |
| 放克浩室 / Funky house | `funky-house` | 14 | 切分伴奏、高频细分 |
| 法式浩室 / French house | `french-house` | 13 | 碎拍素材、高频细分、节拍底鼓、圆润底鼓 |
| 钢琴浩室 / Piano house | `piano-house` | 14 | 钢琴声部、高频细分、拍手反拍 |
| 灵魂浩室 / Soulful house | `soulful-house` | 19 | 风琴和声、分拍和弦、持续和声、切分电钢、柔和电钢和声 |
| 非洲浩室 / Afro house | `afro-house` | 186 | 手打切分、高频细分、圆润底鼓、节拍底鼓 |
| 有机浩室 / Organic house | `organic-house` | 83 | 拨弦式分解、手打切分、敲击切分 |
| 极简浩室 / Minimal house | `minimal-house` | 251 | 敲击切分、切分打击、长尾底鼓、圆润底鼓、节拍底鼓、高频细分 |
| 芝加哥浩室 / Chicago house | `chicago-house` | 19 | 拍手反拍、军鼓反拍、钢琴声部 |
| 车库浩室 / Garage house | `garage-house` | 93 | 风琴和声、分拍和弦、持续和声、高频细分 |
| 贝斯浩室 / Bass house | `bass-house` | 16 | 合成低音、圆润底鼓、切分打击 |
| 低保真浩室 / Lo-fi house | `lofi-house` | 9 | 底噪纹理、军鼓反拍、圆润底鼓、节拍底鼓 |

## 科技舞曲与硬舞 / Techno & hard dance

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 科技舞曲 / Techno | `techno` | 276 | 节拍底鼓、高频细分、金属重音、鼓组过门、切分打击 |
| 底特律科技舞曲 / Detroit techno | `detroit-techno` | 39 | 拍手反拍、高频细分、敲击切分、军鼓反拍、持续和声、分拍和弦、叮叮镲律动 |
| 极简科技舞曲 / Minimal techno | `minimal-techno` | 704 | 敲击切分、金属重音、切分打击、节拍底鼓、圆润底鼓、低频细节 |
| 回声科技舞曲 / Dub techno | `dub-techno` | 122 | 切分打击、分拍和弦、合成旋律、持续和声、底噪纹理 |
| 酸性科技舞曲 / Acid techno | `acid-techno` | 109 | 合成低音、合成主奏、节拍底鼓、高频细分 |
| 工业科技舞曲 / Industrial techno | `industrial-techno` | 110 | 金属重音、圆润底鼓、节拍底鼓、长尾底鼓、场景细节、军鼓反拍 |
| 旋律科技舞曲 / Melodic techno | `melodic-techno` | 52 | 电子短句、分拍和弦、合成旋律、持续和声、节拍底鼓、圆润底鼓 |
| 硬派科技舞曲 / Hard techno | `hard-techno` | 32 | 圆润底鼓、节拍底鼓、长尾底鼓、军鼓反拍、叮叮镲律动 |
| 催眠科技舞曲 / Hypnotic techno | `hypnotic-techno` | 312 | 场景细节、噪声层、切分打击、金属重音、鼓组过门 |
| 电子放克 / Electro | `electro` | 211 | 高频细分、军鼓反拍、长尾底鼓、圆润底鼓、拍手反拍、敲击切分、合成旋律、人声切片、芯片旋律、切分打击、鼓组过门 |
| 电子身体音乐 / EBM | `ebm` | 139 | 合成低音、金属重音、切分打击 |
| 硬派舞曲 / Hardstyle | `hardstyle` | 93 | 节拍底鼓、圆润底鼓、合成主奏、军鼓反拍 |
| 加巴 / Gabber | `gabber` | 24 | 圆润底鼓、节拍底鼓、长尾底鼓、电子纹理 |
| 硬核科技舞曲 / Hardcore techno | `hardcore-techno` | 26 | 圆润底鼓、节拍底鼓、长尾底鼓、分拍和弦、合成旋律 |
| 欢乐硬核 / Happy hardcore | `happy-hardcore` | 56 | 明亮钢琴切分、钢琴声部、芯片旋律、节拍底鼓 |

## 迷幻舞曲与大型电子 / Trance & EDM

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 出神舞曲 / Trance | `trance` | 28 | 合成主奏、电子短句、分拍和弦、合成旋律、圆润底鼓、节拍底鼓 |
| 振奋出神 / Uplifting trance | `uplifting-trance` | 19 | 合成主奏、管弦声部、场景细节、段落重音、噪声层 |
| 前卫出神 / Progressive trance | `progressive-trance` | 41 | 电子短句、合成旋律、持续和声、分拍和弦、圆润底鼓 |
| 迷幻出神 / Psytrance | `psytrance` | 20 | 合成低音、合成主奏、圆润底鼓、电子短句 |
| 果阿出神 / Goa trance | `goa-trance` | 15 | 合成低音、合成主奏、场景细节、噪声层、电子短句 |
| 硬派出神 / Hard trance | `hard-trance` | 11 | 节拍底鼓、合成主奏、合成低音 |
| 电子舞曲 / EDM | `edm` | 12 | 节拍底鼓、圆润底鼓、合成主奏、场景细节 |
| 大房间舞曲 / Big room | `big-room` | 45 | 圆润底鼓、节拍底鼓、下滑底鼓、分拍和弦、合成旋律、段落重音 |
| 未来贝斯 / Future bass | `future-bass` | 13 | 合成主奏、人声切片、拍手反拍 |
| 旋律回响贝斯 / Melodic dubstep | `melodic-dubstep` | 21 | 合成主奏、合成低音、军鼓反拍 |
| 蒙巴顿 / Moombahton | `moombahton` | 89 | 切分打击、合成低音 |

## 碎拍与低音 / Breaks & bass

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 碎拍 / Breakbeat | `breakbeat` | 15 | 碎拍素材、圆润底鼓 |
| 大节拍 / Big beat | `big-beat` | 15 | 碎拍素材、鼓组片段、节拍底鼓、圆润底鼓、切分打击 |
| 丛林 / Jungle | `jungle` | 45 | 碎拍素材、合成低音、鼓组片段 |
| 鼓打贝斯 / Drum and bass | `drum-and-bass` | 343 | 鼓组片段、碎拍素材、合成低音、次低音、军鼓反拍 |
| 液态鼓打贝斯 / Liquid funk | `liquid-funk` | 20 | 柔和电钢和声、持续和声、碎拍素材 |
| 神经放克 / Neurofunk | `neurofunk` | 19 | 合成低音、电子纹理、军鼓反拍 |
| 跳跃鼓打贝斯 / Jump up | `jump-up` | 26 | 合成低音、碎拍素材、切分打击 |
| 碎拍核 / Breakcore | `breakcore` | 15 | 碎拍素材、数字碎拍、数字噪声打击 |
| 英国车库 / UK garage | `uk-garage` | 164 | 高频细分、风琴和声、人声切片、切分打击 |
| 两步车库 / 2-step garage | `two-step` | 138 | 敲击切分、鼓组过门、合成低音、次低音、人声切片 |
| 速度车库 / Speed garage | `speed-garage` | 57 | 合成低音、高频细分、风琴和声 |
| 回响贝斯 / Dubstep | `dubstep` | 105 | 合成低音、次低音、军鼓反拍、长尾底鼓 |
| 重型回响贝斯 / Brostep | `brostep` | 28 | 合成低音、金属重音、军鼓反拍 |
| 未来车库 / Future garage | `future-garage` | 13 | 持续和声、切分打击、低频细节、人声切片 |
| 英伦低音 / UK bass | `uk-bass` | 71 | 合成低音、切分打击、电子纹理 |
| 低音电子 / Bass music | `bass-music` | 17 | 合成低音、段落重音 |

## 复古电子与游戏 / Retro & game

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 合成器浪潮 / Synthwave | `synthwave` | 104 | 拍手反拍、高频细分、鼓组过门、军鼓反拍、持续和声、分拍和弦、合成主奏、合成低音、合成旋律 |
| 暗黑合成器 / Darksynth | `darksynth` | 21 | 合成低音、合成旋律、分拍和弦、持续和声 |
| 弛放浪潮 / Chillwave | `chillwave` | 57 | 分拍和弦、合成旋律、持续和声、柔和电钢和声 |
| 蒸汽波 / Vaporwave | `vaporwave` | 16 | 铃音电钢点缀、切分电钢、碎拍素材、持续和声、分拍和弦 |
| 未来放克 / Future funk | `future-funk` | 118 | 高频细分、碎拍素材、贝斯线 |
| 意式迪斯科 / Italo disco | `italo-disco` | 161 | 电子短句、分拍和弦、合成旋律、鼓组过门、拍手反拍、高频细分、军鼓反拍、合成低音 |
| 欧洲舞曲 / Eurodance | `eurodance` | 69 | 节拍底鼓、圆润底鼓、合成旋律、明亮钢琴切分、钢琴声部 |
| 高能迪斯科 / Hi-NRG | `hi-nrg` | 42 | 电子短句、合成旋律、高频细分、金属重音、鼓组过门 |
| 芯片音乐 / Chiptune | `chiptune` | 19 | 芯片旋律、自动音型、柔和副旋律、合成旋律、数字碎拍、数字噪声打击 |
| 芯片流行 / Bitpop | `bitpop` | 106 | 芯片旋律、自动音型、柔和副旋律、拍手反拍、合成旋律 |
| 调频游戏音乐 / FM game music | `fm-synthesis-game` | 25 | 切分电钢、铃音电钢点缀、合成旋律、人声切片、芯片旋律 |
| 街机音乐 / Arcade | `arcade` | 139 | 游戏音效、芯片旋律、柔和副旋律、切分打击 |
| 管弦游戏配乐 / Orchestral game score | `orchestral-game` | 23 | 管乐答句、管弦声部、段落重音 |
| 日式角色扮演配乐 / JRPG | `jrpg` | 49 | 高音吹管旋律、拨弦式分解、合成旋律 |

## 氛围与实验 / Ambient & experimental

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 氛围音乐 / Ambient | `ambient` | 164 | 持续和声、场景细节、高音点缀、吉他泛音、弓拉泛音层 |
| 暗黑氛围 / Dark ambient | `dark-ambient` | 15 | 持续和声、噪声层、场景细节 |
| 持续音 / Drone | `drone` | 20 | 场景细节、噪声层、持续和声、弓拉泛音层 |
| 太空氛围 / Space ambient | `space-ambient` | 27 | 持续和声、分拍和弦、电子短句、次低音 |
| 新世纪 / New age | `new-age` | 90 | 拨弦式分解、高音吹管旋律、钢琴声部 |
| 冥想音乐 / Meditation music | `meditation` | 50 | 高音点缀、场景细节、次低音、高音吹管旋律 |
| 慢拍电子 / Downtempo | `downtempo` | 160 | 圆润底鼓、长尾底鼓、节拍底鼓、分拍和弦、合成旋律、噪声层 |
| 弛放电子 / Chillout | `chillout` | 26 | 柔和电钢和声、拨弦式分解、持续和声 |
| 巴利阿里 / Balearic beat | `balearic` | 53 | 吉他和弦、手打切分、场景细节 |
| 智能舞曲 / IDM | `idm` | 727 | 切分打击、低频细节、电子纹理、电子短句、金属重音 |
| 故障电子 / Glitch | `glitch` | 38 | 电子纹理、数字碎拍、数字噪声打击、切分打击、敲击切分 |
| 故障嘻哈 / Glitch hop | `glitch-hop` | 34 | 电子纹理、圆润底鼓、合成低音 |
| 工业音乐 / Industrial | `industrial` | 51 | 场景细节、金属重音、电子纹理、切分打击 |
| 噪音音乐 / Noise | `noise` | 52 | 电子纹理、噪声层、切分打击、场景细节 |
| 具体音乐 / Musique concrète | `musique-concrete` | 246 | 场景细节、切分打击、人声切片 |
| 田野录音 / Field recording | `field-recording` | 80 | 场景细节 |
| 电声实验 / Electroacoustic | `electroacoustic` | 51 | 弓拉泛音层、场景细节、切分打击、噪声层、金属重音 |
| 极简主义 / Minimalism | `minimalism` | 353 | 有音高的节奏型、钢琴声部、拨弦式分解、高音吹管旋律 |
| 实验先锋 / Avant-garde | `avant-garde` | 29 | 场景细节、电子纹理、切分打击 |
| 柏林学派 / Berlin school | `berlin-school` | 35 | 电子短句、合成旋律、噪声层、场景细节、持续和声 |

## 西方古典与配乐 / Classical & scoring

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 西方古典 / Classical | `classical` | 57 | 管弦声部、低音木管、钢琴声部 |
| 巴洛克 / Baroque | `baroque` | 159 | 羽管键琴通奏低音、高音吹管旋律、管弦声部 |
| 古典主义 / Classical period | `classical-period` | 33 | 管弦声部、低音木管、高音吹管旋律 |
| 浪漫主义 / Romantic | `romantic` | 25 | 钢琴声部、管弦声部 |
| 印象主义 / Impressionism | `impressionism` | 38 | 拨弦式分解、高音吹管旋律、钢琴声部 |
| 当代古典 / Contemporary classical | `contemporary-classical` | 113 | 弓拉泛音层、有音高的节奏型、管弦声部 |
| 新古典 / Neoclassical | `neoclassical` | 18 | 钢琴声部、管弦声部、拨弦式分解 |
| 古典钢琴 / Classical piano | `classical-piano` | 148 | 钢琴声部、柔和钢琴分解、明亮钢琴切分 |
| 室内乐 / Chamber music | `chamber-music` | 146 | 管弦声部、拨弦式分解、高音吹管旋律 |
| 交响乐 / Symphonic | `symphonic` | 254 | 管弦声部、段落重音 |
| 合唱 / Choral | `choral` | 56 | 持续和声、分拍和弦、风琴和声 |
| 圣乐 / Sacred music | `sacred` | 174 | 风琴和声、持续和声、分拍和弦、高音点缀 |
| 歌剧 / Opera | `opera` | 30 | 持续和声、分拍和弦、管弦声部 |
| 圆舞曲 / Waltz | `waltz` | 15 | 民谣旋律、管弦声部、钢琴声部 |
| 进行曲 / March | `march` | 25 | 军鼓反拍、管乐答句、段落重音 |
| 电影配乐 / Cinematic | `cinematic` | 103 | 管弦声部、段落重音、场景细节 |
| 史诗管弦 / Epic orchestral | `epic-orchestral` | 57 | 段落重音、管乐答句、持续和声、分拍和弦 |
| 预告片配乐 / Trailer music | `trailer` | 34 | 段落重音、鼓组过门、场景细节、噪声层 |
| 混合管弦 / Hybrid score | `hybrid-score` | 11 | 噪声层、管弦声部、节拍底鼓 |
| 恐怖配乐 / Horror score | `horror-score` | 85 | 弓拉泛音层、场景细节、金属重音 |
| 黑色电影配乐 / Film noir | `noir` | 35 | 管乐答句、贝斯线、颤音琴旋律 |
| 音乐剧 / Musical theatre | `musical` | 15 | 钢琴声部、管乐答句、管弦声部 |

## 欧美民间与乡村 / Folk & country

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 民谣 / Folk | `folk` | 119 | 吉他和弦、拨弦伴奏、民谣旋律、高音吹管旋律 |
| 独立民谣 / Indie folk | `indie-folk` | 24 | 吉他和弦、民谣旋律、切分打击 |
| 美式根源 / Americana | `americana` | 30 | 拨弦伴奏、民谣旋律、贝斯线 |
| 乡村 / Country | `country` | 32 | 拨弦伴奏、民谣旋律、切分伴奏 |
| 蓝草 / Bluegrass | `bluegrass` | 12 | 民谣旋律、贝斯线 |
| 乡村摇滚 / Country rock | `country-rock` | 17 | 民谣旋律、失真吉他动机、军鼓反拍 |
| 凯尔特民谣 / Celtic folk | `celtic` | 100 | 民谣旋律、高音吹管旋律 |
| 爱尔兰民谣 / Irish folk | `irish-folk` | 18 | 民谣旋律、高音吹管旋律、手打切分 |
| 苏格兰民谣 / Scottish folk | `scottish-folk` | 20 | 民谣旋律、军鼓反拍 |
| 北欧民谣 / Nordic folk | `nordic-folk` | 26 | 弓拉泛音层、手打切分、持续和声 |
| 巴尔干民间 / Balkan folk | `balkan` | 15 | 民谣旋律、管乐答句、管弦声部 |
| 克莱兹默 / Klezmer | `klezmer` | 11 | 管弦声部、民谣旋律 |
| 波尔卡 / Polka | `polka` | 17 | 民谣旋律、管弦声部 |
| 法语香颂 / Chanson | `chanson` | 15 | 民谣旋律、吉他和弦、钢琴声部 |
| 弗拉门戈 / Flamenco | `flamenco` | 15 | 吉他和弦、手打切分、拍手反拍 |
| 法多 / Fado | `fado` | 11 | 吉他和弦、拨弦伴奏 |

## 拉丁与加勒比 / Latin & Caribbean

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 波萨诺瓦 / Bossa nova | `bossa-nova` | 107 | 吉他和弦、敲击切分、鼓组过门、高频细分、手打切分、贝斯线 |
| 桑巴 / Samba | `samba` | 136 | 高频细分、手打切分 |
| 巴西流行 / MPB | `mpb` | 15 | 吉他和弦、切分电钢、柔和电钢和声、高音吹管旋律 |
| 福罗 / Forró | `forro` | 47 | 民谣旋律、高音点缀、段落重音 |
| 巴西放克 / Baile funk | `baile-funk` | 330 | 人声切片、鼓组过门、节拍底鼓、圆润底鼓 |
| 萨尔萨 / Salsa | `salsa` | 71 | 康加鼓切分、手打切分、管乐答句、金属重音、钢琴声部、敲击切分 |
| 古巴颂乐 / Son cubano | `son-cubano` | 39 | 敲击切分、手打切分、贝斯线 |
| 曼波 / Mambo | `mambo` | 56 | 管乐答句、金属重音、康加鼓切分、手打切分 |
| 恰恰 / Cha-cha-cha | `cha-cha-cha` | 135 | 高频细分、手打切分、金属重音、钢琴声部 |
| 波莱罗 / Bolero | `bolero` | 18 | 吉他和弦、手打切分、管弦声部 |
| 探戈 / Tango | `tango` | 20 | 民谣旋律、管弦声部、钢琴声部 |
| 昆比亚 / Cumbia | `cumbia` | 15 | 民谣旋律、手打切分 |
| 巴恰塔 / Bachata | `bachata` | 17 | 切分伴奏、手打切分 |
| 梅伦格 / Merengue | `merengue` | 15 | 民谣旋律、手打切分、管乐答句 |
| 雷鬼顿 / Reggaeton | `reggaeton` | 21 | 圆润底鼓、敲击切分、合成低音、次低音、拍手反拍 |
| 拉丁流行 / Latin pop | `latin-pop` | 16 | 吉他和弦、拍手反拍、高频细分 |
| 墨西哥流浪乐队 / Mariachi | `mariachi` | 15 | 管乐答句、管弦声部、吉他和弦、拨弦伴奏 |
| 雷鬼 / Reggae | `reggae` | 73 | 风琴和声、切分伴奏、贝斯线 |
| 根源雷鬼 / Roots reggae | `roots-reggae` | 84 | 合成低音、贝斯线、鼓组过门、风琴和声 |
| 迷幻雷鬼 / Dub | `dub` | 330 | 合成低音、鼓组过门、切分打击、分拍和弦、合成旋律、长尾底鼓、圆润底鼓 |
| 斯卡 / Ska | `ska` | 20 | 切分伴奏、管乐答句 |
| 稳拍雷鬼 / Rocksteady | `rocksteady` | 17 | 贝斯线、合成低音、切分伴奏、风琴和声 |
| 舞厅雷鬼 / Dancehall | `dancehall` | 16 | 合成低音、敲击切分、人声切片 |
| 卡利普索 / Calypso | `calypso` | 71 | 有音高的节奏型、高频细分、手打切分 |
| 索卡 / Soca | `soca` | 21 | 有音高的节奏型、切分打击、管乐答句 |

## 非洲与西亚 / African & West Asian

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 非洲节拍 / Afrobeat | `afrobeat` | 14 | 管乐答句、切分伴奏、手打切分 |
| 非洲流行 / Afrobeats | `afrobeats` | 29 | 拨弦式分解、高频细分、鼓组过门 |
| 南非钢琴舞曲 / Amapiano | `amapiano` | 321 | 长尾底鼓、切分打击、鼓组过门、高频细分、手打切分、柔和电钢和声、切分电钢 |
| 南非极简舞曲 / Gqom | `gqom` | 370 | 段落重音、持续和声、鼓组过门、切分打击、长尾底鼓 |
| 西非高生活 / Highlife | `highlife` | 71 | 切分伴奏、管乐答句、手打切分、金属重音 |
| 刚果苏库斯 / Soukous | `soukous` | 19 | 切分伴奏、贝斯线、手打切分 |
| 塞内加尔姆巴拉 / Mbalax | `mbalax` | 48 | 手打切分、切分打击、切分伴奏 |
| 埃塞爵士 / Ethio-jazz | `ethio-jazz` | 40 | 管乐答句、颤音琴旋律、铃音电钢点缀、切分电钢 |
| 津巴布韦拇指琴 / Mbira music | `mbira` | 178 | 有音高的节奏型、高频细分、手打切分 |
| 西非鼓乐 / West African percussion | `west-african-percussion` | 123 | 有音高的节奏型、手打切分、金属重音 |
| 阿拉伯古典 / Arabic classical | `arabic-classical` | 40 | 手打切分、管弦声部 |
| 土耳其民间 / Turkish folk | `turkish-folk` | 27 | 手打切分、管弦声部、拨弦式分解 |
| 波斯古典 / Persian classical | `persian-classical` | 15 | 拨弦式分解、手打切分、高音吹管旋律 |
| 阿尔及利亚拉伊 / Raï | `rai` | 26 | 民谣旋律、手打切分、合成旋律 |

## 东亚与东南亚 / East & Southeast Asian

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 中国风 / Chinese style | `chinese-style` | 37 | 拨弦式分解、高音吹管旋律、段落重音 |
| 国风流行 / Guofeng pop | `guofeng` | 15 | 拨弦式分解、管弦声部、高音吹管旋律 |
| 江南丝竹 / Jiangnan sizhu | `jiangnan-sizhu` | 15 | 拨弦式分解、高音吹管旋律 |
| 民族管弦 / Chinese orchestra | `chinese-orchestral` | 76 | 段落重音、高音吹管旋律 |
| 京剧 / Peking opera | `peking-opera` | 84 | 段落重音、手打切分 |
| 中国民歌 / Chinese folk | `chinese-folk` | 52 | 高音吹管旋律、管弦声部、拨弦式分解 |
| 演歌 / Enka | `enka` | 15 | 高音吹管旋律、管弦声部、切分伴奏 |
| 昭和歌谣 / Kayokyoku | `kayokyoku` | 16 | 管乐答句、管弦声部 |
| 日本邦乐 / Japanese traditional | `japanese-traditional` | 21 | 拨弦式分解、高音吹管旋律 |
| 和太鼓 / Taiko | `taiko` | 34 | 段落重音、手打切分 |
| 雅乐 / Gagaku | `gagaku` | 37 | 管弦声部、段落重音、高音吹管旋律 |
| 韩国国乐 / Gugak | `gugak` | 43 | 拨弦式分解、手打切分、高音吹管旋律 |
| 韩国演歌 / Trot | `trot` | 15 | 民谣旋律、管乐答句、高频细分、鼓组过门 |
| 越南传统 / Vietnamese traditional | `vietnamese-traditional` | 83 | 拨弦式分解、高音吹管旋律、手打切分 |
| 甘美兰 / Gamelan | `gamelan` | 42 | 段落重音、高音点缀、手打切分 |
| 印尼当杜特 / Dangdut | `dangdut` | 14 | 高音吹管旋律、手打切分、合成旋律 |

## 南亚与融合 / South Asian & fusion

| 曲风 | 检索 ID | 变体数 | 代表声部 |
| --- | --- | ---: | --- |
| 印度斯坦古典 / Hindustani | `hindustani` | 74 | 拨弦式分解、手打切分、持续和声 |
| 卡纳提克古典 / Carnatic | `carnatic` | 141 | 手打切分、管弦声部、高音吹管旋律 |
| 宝莱坞 / Bollywood | `bollywood` | 73 | 手打切分、管弦声部、拨弦式分解 |
| 旁遮普邦格拉 / Bhangra | `bhangra` | 39 | 段落重音、手打切分、合成旋律 |
| 卡瓦利 / Qawwali | `qawwali` | 27 | 拍手反拍、手打切分、簧风琴和声替代 |
| 加扎勒 / Ghazal | `ghazal` | 85 | 手打切分、簧风琴和声替代、吉他和弦 |
| 印度融合 / Indian fusion | `indian-fusion` | 91 | 手打切分、拨弦式分解、钢琴声部、柔和钢琴分解 |
| 亚洲地下电子 / Asian underground | `asian-underground` | 73 | 手打切分、鼓组片段、碎拍素材、合成低音 |
| 世界融合 / World fusion | `world-fusion` | 86 | 有音高的节奏型、手打切分、拨弦式分解 |
