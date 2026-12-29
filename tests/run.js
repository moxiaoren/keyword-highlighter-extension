/* tests/run.js — 单测入口：node tests/run.js */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const H = require('./harness');

const specs = [
  './specs/compiler.test.js',
  './specs/arbiter.test.js',
  './specs/storage.test.js',
  /* 【2.0.22 · S4】存储信封：结构版本校验 / reset 全量 / 主题坏值回写 / 白名单无死键 */
  './specs/storage-envelope.test.js',
  /* 【2.0.22 · SEC-01】私网判定单源：三份副本合并成 host-net.js 后的真值表（表驱动，逐行可读） */
  './specs/host-net.test.js',
  /* 【2.0.22 · S5】归一化唯一实现：后台/内容脚本两个世界 60+ 样例一致 + originOf 单源 + MARKS 覆盖 */
  './specs/text-norm-parity.test.js',
  './specs/fetch.test.js',
  /* 后缀「写法 ⇄ 解析」往返：批 2 换了面板控件，落盘语法必须一字不差 */
  './specs/suffix-roundtrip.test.js',
  './specs/important-note.test.js',
  /* 【2.0.22.2 · 用户 m04212】深查不重复发：在飞占位 / 晚到回执 / 后台去重落盘 / 队列位置 */
  './specs/risk-inflight.test.js',
  /* 【2.0.22.2 · 用户 m04343】指向面板两处回弹 bug + 批量条吸顶 + 批量「指向」三档 */
  './specs/scope-batch-ui.test.js',
  './specs/markdown.test.js',
  './specs/version.test.js',
  /* K40 三条用户实测缺陷的不变式（必须有，否则后续更新会把它们改回去） */
  './specs/combo-cells.test.js',
  './specs/hit-geometry.test.js',
  './specs/hot-update.test.js',
  /* 回归范围分类表本身：映射表改错 = 该测的没测，且不会有任何红灯 */
  './specs/impact-mapping.test.js',
  /* 罕见字作为组合核心（规格早已写明，旧实现两边互相排除导致整条失效） */
  './specs/rare-combo.test.js',
  /* 跨节点 run 归并 / 区间映射：普通词与组合词必须共用同一份口径（v1.99.99.8 实测缺陷） */
  './specs/inline-runs.test.js',
  /* 色板与取色器的"合理性"不变式（用户要求：剔除不合理色 + 补必备色 + 5×4 + 可拖动取色器） */
  './specs/color-field.test.js',
  /* 普通词 vs 组合词：匹配结果必须逐字一致（组合词只是多一个"定位在哪个格子"的限制） */
  './specs/match-parity.test.js',
  /* 左右组合词的「指定取值格（右起视觉列）」：留空=旧行为、越界不命中、多格任一命中、colspan 计数 */
  './specs/combo-cell-offset.test.js',
  /* e2e 分组必须自包含 —— 按方面裁组的前提，靠"记得"守不住 */
  './specs/e2e-selfcontained.test.js',
  /* 只读基线的 glob 匹配器：B1..B8 的老语义不许回归，B9 起的段内 '*' 必须不跨 '/' */
  './specs/baseline-matcher.test.js',
  /* 变更相关性预筛（P1/P2）：无关变动不重建、抓取字段变化只走仅消费、拆词/慢填必须重建 */
  './specs/relevance.test.js',
  /* 延迟裁决的调度时机（K56）：还没安静要自己补排、拖过上限必须裁决、上限不许跳过判据 */
  './specs/scheduler-defer.test.js',
  /* 命中为 0 时的自查（K57）：扫描体检计数 + 三种成因的判读（可见没命中 / 只在隐藏里 / 不在本层文档） */
  './specs/diag-selfcheck.test.js',
  /* 「内容凭空出现」的三条兜底（K60）：动画/过渡、文本量暴涨、保守档指纹 */
  './specs/scheduler-fallback.test.js',
  /* 图片命中：读不出地址的图不许被静默丢掉（K62） */
  './specs/img-ocr.test.js',
  /* 图片词条的作用域（可连写多个 `@字段名`）与批量改写口径：与 fields.js 那份镜像对账（2.0.7.2 需求①） */
  './specs/imgkw-batch.test.js',
  /* 【2.0.11 · 用户 m00001】「比对」标记 `#比`：写在图片命中词/动态词上，同一张图都到齐＝一致 */
  './specs/compare-mark.test.js',
  './specs/compare-field-pairs.test.js',
  /* 图片侧比对结论改成行标题格的 ✓ / ◐ / ✗（一类多图任一符合即一致，多项分全一致/部分/全不一致）。
   * 口径见 tests/specs/compare-row-marks.test.js 头部（2026-11-17 · 用户 m03523） */
  './specs/compare-row-marks.test.js',
  /* K70 编辑弹窗布局：R4 独立验收（红队）的清单层复核 —— 与 R3 的用例换角度，互不替代 */
  './specs/k70-editor-layout-r4.test.js',
  /* K71「抓取后续字段」模块启用：编译层的门 / 迁移规则 / 清理清单在声明层的判定 */
  './specs/k71-fetch-enabled.test.js',
  /* K71 返工复验（R4 独立）：脏值共用函数 / CSV-JSON 口径 / 正文按模块归属 / 门未被动过 */
  /* K72 升级兼容与文案收口：A1 导入不丢仅抓取词 / B5 导出即规范形状 / B6 废弃键剔除 / B9 方向单源 / A2·A3·B8 文案 */
  './specs/k72-upgrade-compat.test.js',
  /* K72 复验（R4 独立）：换夹具与写法再判一遍 + B6 落盘对象边界 + B9 运行期哨兵证明单源 */
  /* K74 嵌套表格抓取范围：分层抓取 / 行级优先 / 五值生效 / 取图同源 / 缓存不串味 */
  './specs/k74-nested-fetch-scope.test.js',
  /* K74 复验（R4 独立）：自造三层装置 + 自造 rowspan/colspan 形状 + 归一单源哨兵 + 性能修复等价性 */
  /* K75 复验（R4 独立）：自造三种假表格形状 × 两种落点 + imgAnchors 不消费 + 默认关的三条路
   * （R3 的 K75 用例加在既有 spec 里：fetch / img-ocr / combo-cell-offset / k71-fetch-enabled） */
  /* K76 扫描剪枝口径：`display:contents`（无盒但子树渲染）与 `visibility`（只跳自己）——
   * 旧实现把原生 `checkVisibility` 的布尔值当成"整棵子树不渲染"，于是词在页面上却完全不高亮 */
  './specs/k76-contents-prune.test.js',
  /* K76 复验（R4 独立·红队）：换装置（忠实计算样式/祖先语义 checkVisibility）与角度再判一遍
   * —— 嵌套 contents / 行内与块级标签 / 隐藏祖先的负例 / 退化路径 / 快路径计数哨兵 / 边界持仓 */
  /* K77「命中要符合视觉」：折叠内容算数（闭合 `<details>` 正文 / `content-visibility:hidden`）+ 视觉连续不断词
   * （行内判据从**标签名**改为**计算后的 display**）—— 用户 2026-09-22 口径 */
  './specs/k77-visual-flow.test.js',
  /* K78 三项收口：run 祖先上限（8→128）/ 属性变更的取样范围（按所在上下文）
   * —— ① 作者自己折叠的内容（启发式 + 设置开关）见同一 spec 的后续小节 */
  './specs/k78-collapse-and-depth.test.js',
  /* K79 抓取层级口径重梳：内层＝当前层里**任意单元格**的嵌表 / 外层取值排掉内表（文字与图）
   * / 旧值 outer1·outermost → outer、all → self+inner+outer、auto 原样保留 */
  './specs/k79-fetch-layers.test.js',
  './specs/term-format.test.js',
  /* K79 复验（R4 独立·红队）：另造装置（三层/深层嵌套/th·colspan/同格两表/N 张嵌表/假表格）
   * 与另写判据，逐面拷打内层归属长尾、skipNestedTables 误伤面、旧值逐字等价、仅抓取锚点层判定 */
  /* C7 F-1 回归（存储写失败不许被吞）：补上"三个入口 0 行为级测试"之外的最小诚实性网
   * —— 平台写入口行为级 + popup/options 源码契约；真机证据见
   * `_stage/wayfinder-kh-ui/probe-f1-postfix.js`（注入配额失败） */
  './specs/write-honesty.test.js',
  /* C7 F-5 / F-6 / F-10 的回归网：
   *   · changelog-render：更新日志（真实 172 个版本）渲染后标记不上屏、不产出链接/图片
   *   · 其余源码契约（「稍后」必须落盘 / welcome 读失败不标记已读 / 单源渲染）在 write-honesty 里
   * 真机证据见 `_stage/wayfinder-kh-ui/probe-f5-postfix.js` 与 `probe-f10f6-postfix.js` */
  './specs/changelog-render.test.js',
  /* C7「可选」清单第二批（O-4 / O-5 / O-6）：
   *   · O-4 popup 首屏不许自相矛盾（源码契约）
   *   · O-5 页内编辑器样式读不到必须认账（行为级：桩 fetch 失败 / 半份 / 恢复 / 缓存）
   *   · O-6 死参数 mode 与失效的内联 sm 弹窗 CSS 清干净
   * 真机证据见 `_stage/wayfinder-kh-ui/probe-o4o5o6-postfix.js`（独立探针，含旧代码阳性对照）；
   * 尚未并入 `_e2e/ui.test.js` 回归组 —— 那是下轮该补的（见交付说明的未验证项）*/
  './specs/optional-batch8.test.js',
  /* OCR 语言包清单：结构合法 + 本地 release/lang/ 里已有的包与清单逐字节一致
   * —— 2026-10-05 抓到过一次「sha256 对、bytes 错」的清单谎（详见该 spec 头部） */
  './specs/lang-manifest.test.js',
  /* OCR 文案唯一真源（票 #17 D-17.1）：不变量 9–12 —— 进行中不得染红 / 文案单源/
   * 枚举对账 / 10 个引擎参数不得可配。口径见 tests/specs/ocr-copy.test.js 头部 */
  './specs/ocr-copy.test.js',
  /* 图片 OCR 的链路所有权（S1-b）：不变量 5/7/8 —— 每条请求必有终态、终态必归还一次额度（幂等）、
   * offscreen 不许碰 chrome.storage、不许调 116+ 的 offscreen.hasDocument。
   * 口径见 tests/specs/ocr-link.test.js 头部 */
  './specs/ocr-link.test.js',
  /* 长图分块与方向纠正（S1-c）：不变量 1–4 —— 静默丢必须带告知字段 / 触块数上限必须带覆盖信息 /
   * 未就绪不得静默降级 / 试转判决是纯函数。纯判决层 + **假引擎端到端**（真的跑一遍 runJob，
   * 所以"回执里到底有没有那个字段"也是可断言的）。口径见 tests/specs/ocr-long-image.test.js 头部 */
  './specs/ocr-long-image.test.js',
  /* OCR 引擎资产（S2）：随包 ORT 三件的字节账、`vendor/ppu-*` 导入闭包自洽（无裸 specifier——
   * MV3 无 import map，裸 specifier 必抛）、models-manifest ↔ release/models 逐字节一致。
   * 口径见 tests/specs/engine-assets.test.js 头部 */
  './specs/engine-assets.test.js',
  /* 识别引擎选型与回落（S2-b）：不变量 6 + 判据 ④ —— `ppocr` 档不许回落、`auto` 档回落要带原因
   * 且按会话持久、缺 `engine` 如实回 `missing-engine`、存量 `quality` 迁移成 `engine=auto`。
   * 口径见 tests/specs/ocr-engine.test.js 头部 */
  './specs/ocr-engine.test.js',
  /* PDF 正文抽取（2.0.6.5 需求②）：纯函数层 —— 对象/流的解析、Flate 解压后的内容流
   * `Tj/TJ/'/"` 取字、ToUnicode CMap 反查、页面顺序与坏文件的可读报错。
   * 口径见 tests/specs/pdf-text.test.js 头部 */
  './specs/pdf-text.test.js',
  /* PDF 占位命中（2.0.6.5 需求②内容侧）：认引用 → 占位符还原成 `<span data-khpdf>` →
   * 建 `kind:pdf` 条目并发 `OCR_PDF` → 回执行文本归一成 `lineList` → 三态边框判据。
   * 口径见 tests/specs/pdf-hit.test.js 头部 */
  './specs/pdf-hit.test.js',
  /* 设置页与面板的引擎可感知面（S2-c）：判据 ④（档位零命中）/ 只读「高级信息」与源码常量对账 /
   * 迁移提示关得掉 / 自检三件事 / 面板降级告知。口径见 tests/specs/ocr-options.test.js 头部 */
  './specs/ocr-options.test.js',
  /* 交接清单单源（2026-10-11 任务 P 根治）：两条打包入口必须打同一份、PS1 必须带 BOM、
   * Node 侧不许再打包期现渲染（原先 Node 现渲染 vs PS1 打手工快照＝同一个包两种内容） */
  './specs/migration-checklist.test.js',
  /* K80（2.0.1.14）识别在飞时给重建让路：上限必须硬、"顺延"不许变成"丢弃"。
   * 口径与 T2 真机读数见 tests/specs/ocr-yield.test.js 头部 */
  './specs/ocr-yield.test.js',
  /* K80（2.0.1.14）配置没真变就不许动页面：未知键（版本标记/OCR 缓存）不许触发全页重建，
   * 含一条"全仓配置读键 ⊆ Config.defaults"的守卫。口径见 tests/specs/config-noop.test.js 头部 */
  './specs/config-noop.test.js',
  /* T57（真机事故）备注卡片的配置刷新：第二次 bind 的新引用必须生效、卡片开着时当场落新配色，
   * 同时钉住"监听只装一次 / 引用没变不碰 UI / 没显示不碰 DOM"三条不许被顺手改掉的契约。
   * 口径见 tests/specs/note-card.test.js 头部（分类那条仍在 config-noop.test.js 的 T36b） */
  './specs/note-card.test.js',
  /* 2.0.2.4 需求④：「字段」控件的胶囊预览（名字 + 后缀徽标、✕ 按段删、read() 仍回整串原文、
   * 后缀图例常显、选项页加载顺序）。口径见 tests/specs/labels-field.test.js 头部 */
  './specs/labels-field.test.js',
  /* 2.0.2.7 需求①②：候选词字段（核心词/标题词/图片命中词）常态只显胶囊、末尾 `+` 展开输入框，
   * 切分口径跟「正则」开关走；数值字段（尺寸/字号/张数）常态只显值胶囊，数字框仍活在同一 id 上。
   * 口径见 tests/specs/cands-int-field.test.js 头部 */
  './specs/cands-int-field.test.js',
  /* 编辑器弹窗 860 → 1040 + 可横向拖宽（独立窗口同步加宽）/ 设置页置顶排序「胶囊与下拉框同一个框」。
   * 口径见 tests/specs/modal-width-resize.test.js 头部（2.0.2.7 · 用户 m01629 需求③④） */
  './specs/modal-width-resize.test.js',
  /* 命中的图折进卡片（卡片已有的图不再重复画）/ 命中图红框与命中词 title / 灯箱「识别原文」
   * 标出命中词。口径见 tests/specs/note-img-fold.test.js 头部（2.0.2.7 · 用户 m00292） */
  './specs/note-img-fold.test.js',
  /* 2.0.2.19 需求②③⑤：OCR 全文按列带排成表格（图里表格 / 横排两栏）、抓取字段值＝图片动态词
   * （AND 语义）、图里表格行「姓名|张三」并进抓取字段表且同值合并。口径见该 spec 头部 */
  './specs/ocr-layout.test.js',
  /* 【2.0.7.2 需求⑤】标签页级临时禁用：只影响当前标签页 / 任何网址都不高亮 / 关标签页即取消 /
   * 重启不残留（storage.session）＋「后台只推给那个标签页」的热生效链路。口径见该 spec 头部 */
  './specs/tab-disable.test.js',
  /* 2.0.8「扫描期计算样式复用」：同一元素一轮扫描里只问一次 getComputedStyle
   * （原生 checkVisibility 判否时 collapsedInPlace / customCollapseExpandable 会沿祖先链逐个问，
   * 而相邻元素的祖先链高度重合）—— 断言"总调用数 === 被问过的元素数"，并锁住跨轮不陈旧 */
  './specs/scan-style-memo.test.js',
  /* 2.0.8「文案跳转」：设置页正文里的指路文案改成真链接（`<a href="#sec-help" data-hspan="about">`），
   * 走 `options.js` 的 `goSection()` 通道 —— 这里对账分区 id / 二级 Tab id / 欢迎页路径三处资产 */
  './specs/copy-jumps.test.js',
  /* 2.0.8.4 五条用户需求：贴边重建（调度 skip 兜底）/ 钉住不跳（脏判据 + 顶边锚定 + 行指纹）/
   * 浮窗单卡收起 / AI 对话助手（后台唯一出口 + 默认 DeepSeek + 纯自由对话）/ 推荐词（列头拿
   * CSV_HEADERS 判、导入复用批量导入）。口径见 tests/specs/v2084.test.js 头部 */
  './specs/v2084.test.js',
  /* 2.0.8.5 三条：AI 助手改走 DeepSeek 网页对话（免 Key）+ AI 分页重做 + 重要笔记无感重建。
   * 口径见 tests/specs/v2085.test.js 头部 */
  './specs/v2085.test.js',
  /* 2.0.8.6：软著核对整块移除 → 换成「图文合并」；贴边默认钉住置顶第一个词并展开；
   * 贴边条可上下拖、AI 页签更宽一档。口径见 tests/specs/v2086.test.js 头部 */
  './specs/v2086.test.js',
  /* 2.0.8.7：图文合并的命中闸门（图这次真命中才出行）、AI 审核的本地词库初筛与配置归一。
   * 口径见 tests/specs/v2087.test.js 头部 */
  './specs/v2087.test.js',
  /* 2.0.8.8：贴边底色复用卡片原色、隐私政策行校验（名/开徽标 + 浅绿/浅黄）、
   * 开发者与核准主体的同法人判定、法人名解析。口径见 tests/specs/note-check.test.js 头部 */
  './specs/note-check.test.js',
  /* 2.0.8.15：隐私政策那一格常常只有链接 / 按钮文字，判定改为后台抓链接正文
   * （background/policy.js + policySource + 全角零宽归一）。口径见 tests/specs/policy.test.js 头部 */
  './specs/policy.test.js',
  /* 2.0.8.9：闪烁根治（渲染签名幂等 + prune）与复制保护窗口（有选区不动 features DOM）。
   * 口径见 tests/specs/v2089.test.js 头部 */
  './specs/v2089.test.js',
  './specs/v20812.test.js',
  './specs/v20813.test.js',
  './specs/v20813b.test.js',
  /* 2.0.8.11：体检 E1「失败谎报成功」（mutate 返回布尔 + 调用方护栏）与 C4「本站开关
   * 把扩展 id 写进 siteDisabledMap」。口径见 tests/specs/v20811.test.js 头部 */
  './specs/v20811.test.js',
  /* 2.0.8.18 需求①：图片命中词/动态词的「值一致性」口径收敛到 `src/core/text-norm.js` 一份实现
   * （空白/全半角/零宽/大小写分级折叠 + 纯 ASCII 词边界 + 短值不当判据）。口径见该 spec 头部 */
  './specs/text-norm.test.js',
  './specs/compare-core.test.js',
  './specs/compare-sources.test.js',
  /* 2.0.8.18 需求②（P1）：合并行冲突呈现 —— 每行 onConflict 五档（mark/both/ocr/fetch/skip），
   * 策略只决定显示哪个值，另一路永远留在悬停里。口径见 tests/specs/v20818p1.test.js 头部 */
  './specs/v20818p1.test.js',
  /* #116：写错的 `@字段名` 不再静默——诊断清单（只提示、不改判定），见 scope-issues.test.js */
  './specs/scope-issues.test.js',
  /* 2.0.10 四条需求的不变式：中英文标点 1:1 折叠 + 空行硬边界 / 图片命中词宽松兜底 /
   * 列表弹窗拖动排序 / 裁剪宽度只增不减 + 政策小标绝对定位。口径见 tests/specs/v2010.test.js 头部 */
  './specs/v2010.test.js',
  './specs/perf-2010.test.js',
  /* 证书/授权书结构化自动进表。口径见 tests/specs/ocr-auto.test.js 头部 */
  './specs/ocr-auto.test.js',
  /* 发版口径断言：说明页必须存在；稳定版必须汇总上一个稳定版之后的全部测试版。见 specs/release-audit.test.js */
  './specs/release-audit.test.js',
  /* 发版门禁 / Release 附件白名单：错版包、上传失败、晋级失败、线上自检超时/不一致的故障注入。见 specs/release-gates.test.js */
  './specs/release-gates.test.js',
  /* 稳定版说明的测试版汇总：范围/去重/注入说明页草稿/三条出口共用一份数据。见 specs/notes-summary.test.js */
  './specs/notes-summary.test.js',
  /* 【2.0.14 需求二】重要笔记按页收录：开关默认关 / 页序 / 置顶不重复 / 只挂当前页 /
   * 单页隐藏页签 / 全名不截断 / 切页记住滚动位置。见 specs/note-paging.test.js 头部 */
  './specs/note-paging.test.js',
  /* 能力清单唯一真源（台账 2026-11-14 第 1 条）：定位句干净、两层条数与 id、
   * 每个界面落点的 probe 真能命中、首屏胶囊与卖点 chip 同源。见 specs/abilities.test.js */
  './specs/abilities.test.js',
  /* 三步上手：三张卡必须是真的链接，且 #sec-xxx 都是设置页真实分区（台账 #11） */
  './specs/welcome-steps.test.js',

  /* 台账 #10：版本说明只由一处渲染函数产出（welcome 与 options 共用）；欢迎页只列未读，
   * 全读过时留一行「本版说明已读，点开回看」。见 specs/changelog-single-source.test.js */
  './specs/changelog-single-source.test.js',

  /* 【2026-11-14 批1】列表弹窗纯呈现改造：吸顶头 / 行型 / 快加不回抢焦点 / 批量危险区 /
   * 隐藏勾选警告 / 图例一项一行。见 specs/list-modal-uplift.test.js */
  './specs/list-modal-uplift.test.js',
  /* 批 3：搜索命中高亮与计数（筛中 K 条 / is-hit / 「筛中：…」/ 零结果一键清空）。 */
  './specs/list-search-hit.test.js',
  './specs/trim-shape.test.js',
  /* 自动行参与比对（别名 / 收敛 / 严格开关 / ⚙ 待配置）。口径见 specs/auto-compare.test.js 头部 */
  './specs/auto-compare.test.js',
  /* 校验中心（T5）：三处配置的只读汇总。口径见 specs/compare-center.test.js 头部 */
  './specs/compare-center.test.js',
  /* 悬停降维（T6）：结论先行 / 最多三句 / 差异类型。口径见 specs/tip-t6.test.js 头部 */
  './specs/tip-t6.test.js',
  /* 2.0.14 案例页（后台详情页整份快照的行结构）下的 PDF 归属三条 + 证书/勾选行。见 specs/platform-replica.test.js 头部 */
  './specs/platform-replica.test.js',
  /* 2.0.14.5（用户 m13119）：PDF 抓取串行（一次只点一份）、一格多份都出牌、比对一致时原文仍高亮 */
  './specs/pdf-grab-queue.test.js',
  /* 2.0.15.2 审核后台模板页（fixture 结构）：3 张 1280×360 截图 / 64×64 图标 / 左右格跨 span /
   * 上下格嵌表 / 三份资质 PDF（?v=3 在两标题一格那行）。改模板走 _tools/build-audit-page.js */
  './specs/audit-template.test.js',
  /* 2.0.16：AI 助手改走太极AI 网页通路（站点协议 / 法人兜底 / 设置页接线）。见 specs/taiji.test.js 头部 */
  './specs/taiji.test.js',
  /* 2.0.16.3：上下格组合词命中 ⇒ 命中行整行底色（只认 combo-tb；类名/变量/撤色记账） */
  './specs/renderer-row-tint.test.js',
  /* 2.0.16.6（用户 m19162 问题② / m19982）：长行孤立字母清洗 + 可疑值只标不改（suspect） */
  './specs/ocr-noise.test.js',
  /* 主标题/图标本地风险初筛（词库命中 + 卡片徽标 + AI 深查契约）。见 specs/risk-audit.test.js 头部 */
  './specs/risk-audit.test.js',
  /* 2.0.20 UI 体检（批次 A/B）：深色主按钮令牌、焦点环、24px 触区、空态收敛、可访问名称 */
  './specs/u2020-ui-a11y.test.js',
  /* 九问 Bot API 第三条通道（内网 Dify 兼容：地址钉扎 / Key 不外泄 / SSE 半包 / 探测点）。见 specs/jiuwen.test.js 头部 */
  './specs/jiuwen.test.js',
  './specs/risk-routing.test.js',
  /* 深查新字段：包名入参 / 上架市场 / 开发者风险 / 低质灰产 / 可点击信源。见 specs/risk-fields.test.js 头部 */
  './specs/risk-fields.test.js',
    /* 【2.0.20.2 · 用户 m16306】对话窗内联图片 + 分享码只装非默认字段 */
  './specs/ai-chat-img.test.js',
  './specs/share-short.test.js',
/* 2.0.19.30 · 用户 m14593：深查 v4（包名判断违规网站 / 固定 10 市场 / detail）。见 specs/risk-v4.test.js 头部 */
  './specs/risk-v4.test.js',
  /* 2.0.19.27 · 用户 m13230：PDF 读取链路整体回退到 2.0.19.21（方案 A 之前），失败原因与重试保留。见 specs/pdf-retry.test.js 头部 */
  './specs/pdf-retry.test.js',
  /* 2.0.19.28 · 用户 m14106：PDF 串行队列的排队时间不再算超时；解析进 worker。见 specs/pdf-queue.test.js 头部 */
  './specs/pdf-queue.test.js',
   './specs/perf-2020.test.js',
  /* 2.0.19.29 · 用户 m14364：比对基准要取自动抓取进表的值。见 specs/cmp-baseline-fallback.test.js 头部 */
  './specs/cmp-baseline-fallback.test.js',
  /* 2.0.20.1 · 用户 m16325：「全部字段」的词必须对每个字段生效（并集），不再被该字段的专属词吞掉 */
  './specs/scope-union.test.js',
  /* 2.0.20.3 · 用户 m16794：后缀方向保存 / 深查四件套门槛 / 滚轮归一 / 比对取提取内容。见 specs/req-2020203.test.js 头部 */
  './specs/req-2020203.test.js',
  /* 2.0.20.3 · 用户 m16794 ④ / m16973：图标二维码（徽标 + 浮层，只认「图标」字段那张图） */
  './specs/req-2020203-qr.test.js',
  /* 2.0.20.4 · 用户 m17300：大图模式关掉再开，滚轮/load/resize 必须仍在（灯箱监听常驻） */
  './specs/req-2020204.test.js',
  // 2.0.20.5 · 用户 m17806：按字数裁（~N）过的值也要有复制按钮
  './specs/req-2020205.test.js',
  /* 2.0.20.7 · 用户 m18169：登记号默认复制 + 深查缓存竞态 */
  './specs/req-2020207.test.js',
  /* 2.0.19.25 用户 m12696 五项：隐私弱正文不判红 / 登记号字母段与位数 / 期限归属 / 锚点方向。见 specs/m12696.test.js 头部 */
  './specs/m12696.test.js',
  /* P3（S6）：文案单源（data-kh-copy）+ 折叠控件单源（foldControl）。见 specs/copy-single-source.test.js 头部 */
  './specs/copy-single-source.test.js',
  /* 2.0.22.7 · 用户 m06574 / m06795：登记号核验（只走综合查询、自动查第一条、证书编号零出现）。见 specs/reg-verify.test.js 头部 */
  './specs/reg-verify.test.js',
  /* 2.0.22.9 · 用户 m07931：P1 队列上限 / 全局进度与整体取消 / 面板预热 / 空闲回收双通道。
   * 口径与真机读数见 specs/ocr-p1.test.js 头部 */
  './specs/ocr-p1.test.js',
  /* 2026-12-15 · A-01：以下四份曾漏登记、从未由 npm test 执行。补登记不放宽任何用例；
   * 若既有用例已与现行产品契约漂移，必须查清真实回归还是断言过期后单独修，不得静默删除。 */
  './specs/k71-r4-recheck.test.js',
  './specs/k75-r4-recheck.test.js',
  './specs/site-gate.test.js',
  /* 2026-12-24 · 2.0.23.32 需求⑦ 专注模式（只在本标签页执行 / 其他标签页可临时启用） */
  './specs/focus-mode.test.js',
  /* 2026-12-29 · 2.0.27 30×10MB 大图：后台缩略图按目标尺寸解码（不整图解码） */
  './specs/img-thumb-resize.test.js',
  './specs/symbol-input-parse.test.js'
];

/* A-01：清单仍是显式顺序（历史执行顺序可读），但目录里新增的 spec 自动追加，
 * 并在执行时核对每个文件至少通过 1 例——遗漏登记不再等于静默不跑。 */
const specDir = path.join(__dirname, 'specs');
const listed = new Set(specs.map((s) => path.basename(s)));
for (const file of fs.readdirSync(specDir).filter((f) => /\.test\.js$/.test(f)).sort()) {
  if (!listed.has(file)) {
    specs.push('./specs/' + file);
    if (process.argv.indexOf('--kh-single') < 0) console.log('  [auto] 自动纳入未显式登记的 spec：' + file);
  }
}

/* T-07：默认每个 spec 一个独立 Node 进程。失败用例、未清理的定时器、共享 chrome.storage
 * 或直接改过的 KH 模块都到不了下一份 spec；子进程结果用私有临时文件回传，不解析 stdout。 */
const SINGLE_FLAG = '--kh-single';
const singleIdx = process.argv.indexOf(SINGLE_FLAG);

function shuffled(list) {
  if (process.env.KH_SHUFFLE !== '1') return list.slice();
  const seed = Number(process.env.KH_SHUFFLE_SEED) || 20261216;
  let state = seed >>> 0;
  const rand = () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 4294967296; };
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  console.error('[T-07] 以随机顺序运行全部 spec（seed=' + seed + '）');
  return out;
}

if (singleIdx >= 0) {
  (async () => {
    const rel = process.argv[singleIdx + 1];
    let loadError = null;
    try {
      if (!rel) throw new Error('缺少要运行的 spec');
      const before = H.snapshot();
      await require(rel)();
      await H.settle();
      const after = H.snapshot();
      if (after.pass - before.pass <= 0) throw new Error(rel + ' 实际通过 0 例（空文件/全部跳过/未注册测试）');
    } catch (err) {
      loadError = err;
      console.error('\n✗ 加载 ' + rel + ' 失败：' + (err && err.message));
      console.error(err && err.stack);
      process.exitCode = 1;
    }
    const snap = H.snapshot();
    if (loadError) { snap.fail += 1; snap.failures.push({ where: String(rel), message: loadError.message, stack: loadError.stack }); }
    try { fs.writeFileSync(process.env.KH_SPEC_RESULT_FILE, JSON.stringify(snap)); } catch (e) { console.error('无法回传 spec 结果：' + e.message); process.exitCode = 1; }
    if (snap.fail) process.exitCode = 1;
    /* 常驻定时器不阻塞结果回传；先刷 stdout 再退出。 */
    setTimeout(() => process.exit(process.exitCode || 0), 0);
  })();
} else {
  (async () => {
    const TIMING = process.env.KH_TIMING === '1';
    const order = shuffled(specs);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-unit-'));
    const total = { pass: 0, fail: 0, skip: 0, assertions: 0, failures: [], skips: [] };
    const specTimeout = Math.max(1000, Number(process.env.KH_SPEC_TIMEOUT_MS) || 120000);
    try {
      for (let i = 0; i < order.length; i++) {
        const rel = order[i];
        const t0 = Date.now();
        const resultFile = path.join(tmp, 'spec-' + i + '.json');
        const r = spawnSync(process.execPath, [__filename, SINGLE_FLAG, rel], {
          cwd: path.join(__dirname, '..'),
          env: Object.assign({}, process.env, { KH_SPEC_RESULT_FILE: resultFile }),
          stdio: ['ignore', 'inherit', 'inherit'], timeout: specTimeout
        });
        let snap = null;
        try { snap = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch (e) { snap = null; }
        if (!snap) {
          const why = r.error ? r.error.message : ('子进程退出码 ' + r.status + (r.signal ? '，信号 ' + r.signal : '')); 
          snap = { pass: 0, fail: 1, skip: 0, assertions: 0, failures: [{ where: rel, message: '隔离子进程未回传结果：' + why }], skips: [] };
        }
        total.pass += snap.pass; total.fail += snap.fail; total.skip += snap.skip; total.assertions += snap.assertions;
        total.failures.push.apply(total.failures, snap.failures || []);
        total.skips.push.apply(total.skips, snap.skips || []);
        if (TIMING) console.error('  [timing] ' + String(Date.now() - t0).padStart(7) + 'ms  ' + rel);
      }
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 临时结果目录，清理失败不影响成绩 */ }
    }
    H.report(total);
    const S = total;
    const README = path.join(__dirname, '..', 'README.md');
    const m = /单元测试（共 (\d+) 项：(\d+) 通过 \+ (\d+) 跳过/.exec(fs.readFileSync(README, 'utf8'));
    if (!m) {
      console.error('\n✗ README 里找不到「单元测试（共 N 项：P 通过 + S 跳过）」这一行 —— 文档数字没人核对');
      process.exitCode = 1;
    } else if (Number(m[1]) !== S.pass + S.fail + S.skip || Number(m[2]) !== S.pass || Number(m[3]) !== S.skip) {
      console.error('\n✗ README 写「共 ' + m[1] + ' 项：' + m[2] + ' 通过 + ' + m[3] + ' 跳过」，实测「共 ' +
        (S.pass + S.fail + S.skip) + ' 项：' + S.pass + ' 通过 + ' + S.fail + ' 失败 + ' + S.skip + ' 跳过」—— 请同步 README.md');
      process.exitCode = 1;
    } else {
      console.log('\n✓ README 的单测数字与实测一致（共 ' + m[1] + ' 项：' + m[2] + ' 通过 + ' + m[3] + ' 跳过）');
    }
    console.log('✓ 隔离执行：' + order.length + ' 个 spec 各用独立进程；执行了 ' + S.assertions + ' 次断言');
    setTimeout(() => process.exit(process.exitCode || 0), 0);
  })();
}
