---
name: samples
description: 根据乐器、质感、风格查找音色、变体和实际可用的 Strudel 播放写法。
---

# 选音色

用 nova samples list 浏览目录。检索按文字匹配，空格分开的关键词同时命中。先用乐器名定位，再按音色在编曲中的角色收窄。以下示范分步找柔和的电钢琴。

~~~sh
nova samples search epiano
nova samples search epiano --character 柔和
nova samples info gm_epiano1 --limit 3
~~~

用 --style 加风格 ID 可看具体推荐理由。无匹配时减少筛选条件。按返回的 playback 保留音色名、变体索引和 bank，音高与力度按作品调整。外部采样首次播放可能需要网络；离线创作可用 sine、triangle 等内置合成器。
