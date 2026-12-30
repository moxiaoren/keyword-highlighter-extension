# 发版手册（测试版 → 稳定版）

## 通道模型

```
稳定通道（所有用户）  update.xml（浏览器读它升级）+ latest.json（人看 / 首页与脚本用）
测试通道（测试者）    update-beta.xml（测试版那个包的浏览器读它）+ latest-beta.json（人看 / edge-load-beta.js 用）
```

> 2026-10-05 起**扩展内部不再自己检查更新**：插件弹窗只剩「稳定版 ⇄ 测试版」通道开关
> （只写本机 `chrome.storage.local.khUpdateChannel`，不下载任何东西）。升级一律交给浏览器自己的
> crx 自动更新通道 —— 稳定版读 `update.xml`，测试版那个包读 `update-beta.xml`。

- **测试版 = 提前发出的"下一个版本号"**。Chrome 的 `manifest.version` 只允许 `x.y.z` / `x.y.z.w`，
  **不允许 `-beta` 后缀**，所以不要用后缀表达"预发布"：稳定发 2.1.0，测试就发 2.1.1，
  测好了用**同一个版本号**再走一遍稳定通道即可。
- **测试版是"另一个扩展"，两条通道彻底分开**（`scripts/release-beta.js` 的整套设计）：
  正式版用 `release/key.pem` 签名，ID `kpakjonpfookjchkfinfhkojiamjcedj`；
  测试版用 `release/key-beta.pem` 签名，ID `ohjcaheamdifcldcofpblbejlpmgnhjc`。
  打包测试版时脚本会**改三处 manifest**：`key`（固定测试版 ID）、`update_url`（指向 `…/update-beta.xml`）、
  `version_name`（`x.y.z beta`，扩展据此知道自己该读测试清单）。
  ⇒ 测试版**有自己的一条 crx 自动更新通道**（`update-beta.xml`），可以和正式版同时装、各自更新。
- ⚠️ 代价（必须告诉测试者）：测试版是另一个扩展 ⇒ **晋级正式版后不会被自动升级**，要卸载测试版再装正式版；
  它也有**自己的 storage** ⇒ 关键词/分组是空的，需要先从正式版导出再导入。
- **两条通道的清单与更新文件互不触碰**：测试版发布只写 `latest-beta.json` + `update-beta.xml`，
  **绝不碰** `latest.json` / `update.xml` —— 那两个是稳定版专用文件，改了会把测试版推给所有用户 ✗。

## 发布链路：只走本地（2026-11-11 定稿）

**唯一发布路径 = 本机三连**：`release-beta.js` / `release.js` 出包 → `publish-gh.js` 推 gh-pages →
（**每条通道出包后都要再跑 `gh-release.js` 建 Release**：测试版标 pre-release，稳定版标正式；稳定版 Release 会**同时挂同版本 beta crx/zip**）。**CI 不参与发布**。

- `.github/workflows/release.yml` 已在仓库里**手动停用**（Actions 页面状态 `disabled_manually`），
  所以 `git push` 一个 tag 不会再触发它、也不会再出现 Release 红 X。
- **tag 只是标记**，标的是"这一版发布时对应的提交"，供追溯与回滚判断；打不打、推不推都不影响用户端。
- 为什么不是"先推 tag、让 CI 打包"：本地已发过的版本，CI 再打一次包字节必然不同（时间戳/压缩顺序），
  会撞 `release-guard` 的"同名版本禁止覆盖"闸（实测 2.0.8.23 的 Release run 就是这么红的）。
  这个闸是防"同名版本指向另一份字节"的护栏，不该为迁就 CI 而放宽。
- 想恢复 CI 发布：先在 Actions 里启用 workflow，再把本地流程改成"只打 tag、不 publish"，
  并且**不要**在本地和 CI 各发一次 —— 两条路径只能选一条。
- CI 里保留的是 **e2e 真机回归**（`.github/workflows/e2e.yml`，tag 与 PR 都跑），它只校验、不发布。

### 每版说明页（`release/notes/v<ver>.html`）必须用 Answer me with HTML 生成

- **不许**用 `scripts/release-notes-html.js` 出页面：那是 2.0.8.18 的旧模板（4–5 KB，样式与旧版说明页不一致），只保留它生成 `notes/index.html` 索引的能力。
- 流程：先写草稿 `.tmp/notes/v<ver>.md`（frontmatter `template: sheet` + `theme: paper`），再用插件 CLI 渲染到站内路径：

```bash
node "C:/Users/caitiff/.dsh/profiles/desktop/node_modules/answer-me-with-html/skills/answer-me-with-html/scripts/am.mjs" \
  render - --no-open -o "release/notes/v<ver>.html" < .tmp/notes/v<ver>.md
```

- 输出必须看到 `✓` 且 `STE ✓ 0 warnings`；有 `STE n warnings` 就按提示改草稿再渲染（最多两轮）。页面应 150–190 KB（自带主题与 CSP），页面里带 `generator: Answer me with HTML`。
- 稳定版的草稿要**汇总上一个稳定版以来的全部测试版要点**（脚本 `scripts/notes-summary.js` 可帮取摘要），不是只写最后一个测试版。
- 渲染完再跑 `publish-gh.js`（`SITE_FILE_RE` 已包含 `notes/*.html`），线上校验 `curl -o /dev/null -w '%{http_code} %{size_download}'`。

## 自动化脚本一览

| 脚本 | 作用 | 典型用法 |
|---|---|---|
| `scripts/release.js` | **稳定版完整流水线**：门禁 → 打包 → 签名 crx → 生成 `latest.json` / `update.xml` → 汇总 | `node scripts/release.js --promote`（**稳定版必须带 `--promote`**：它顺带出同号 beta 镜像；只写 `--channel stable` 会把测试通道留在旧号） |
| `scripts/release-guard.js` | **发版前两道闸**（两个 release 脚本共用）：①工作树不干净拒绝发版 ②线上同名版本已存在拒绝覆盖。**不再在出包时打 tag**：那时产物还没提交、线上 Release 还没建，提前打标会标错提交或留下半截成功 | 由 `release.js` / `release-beta.js` 自动调用；应急绕过 `--allow-dirty` / `--allow-reuse` |
| `scripts/release-finalize.js` | **发版收尾**：只对当前 `HEAD` 建/核对 annotated tag 并推送，再核对远端 peeled 提交与 GitHub Release 的 `target_commitish`（必须是精确提交 SHA）。中断可重跑；远端同提交的轻量 tag 会升级，不移动指向别的提交；分支名、代码回退、手工挪 tag 都会红灯。须在产物提交并推送、`publish-gh.js`、`gh-release.js` 全部成功后运行；`--check` 只核对不改 | `node scripts/finalize-release.js --version=<ver> --channel=beta`（稳定版用 `--channel=stable`） |
| `scripts/changelog.js` | 从 `src/ui/changelog.js` 生成仓库根 `CHANGELOG.md`（最近 30 版）；`--check` 只核对不同步则退出码 1，已接进出包前置 | `node scripts/changelog.js` / `node scripts/changelog.js --check` |
| `scripts/release-beta.js` | **测试版流水线**（与正式版完全分离）：复用 `package.js` 的门禁与打包 → 改 manifest 三处 → 重打成测试版 zip → 用测试版密钥签 crx → 写 `latest-beta.json` / `update-beta.xml`。**crx 签发失败立即中止**：不写新清单/更新源；成功也只提示收尾命令，不提前打 tag（不再保留 zip-only 成功路径） | `node scripts/release-beta.js` |
| `scripts/update-config.js` | **只重生成更新配置**（latest.json / latest-beta.json / update.xml / update-beta.xml），不重新打包 | `node scripts/update-config.js --channel stable --zip <zip> --crx <crx>` |
| `scripts/publish-gh.js` | 推到 gh-pages（**不需要 git**，走 GitHub API）。**测试版必须加 `--beta-only`**：否则它还要去收集稳定版清单、而稳定版产物不在本机 ⇒ 直接中止；站点资产（语言包 + OCR 模型）没变时加 `--skip-assets`（旧名 `--skip-lang` 仍兼容；gh-pages 建 tree 用 `base_tree`，不发＝原地保留）。**首次带模型发版必须去掉它**，否则站点上没有 `models/`，主引擎首次识别会 404 | 测试版：`GH_TOKEN=… node scripts/publish-gh.js --beta-only`<br>稳定版：`GH_TOKEN=… node scripts/publish-gh.js` |
| `scripts/gh-release.js` | **线上 Release（每个版本都建）**：测试版建 `v<ver>-beta` 并标 pre-release，稳定版建 `v<ver>` 标正式（用户口径 2026-11-09）；测试版说明取本版 changelog，稳定版说明 = **这一段测试版要点的汇总** + 本版正式说明。附件由 `release-assets.js` 按通道白名单选取并核对包内 manifest/版本，上传后重拉 Release 做最终对账（缺失/大小/摘要/白名单不符均失败退出）。当前版本的 `target_commitish` **无论测试还是稳定都写精确 HEAD SHA**；tag 已在远端时不再传 `target_commitish`。`--prune-test` 删掉所有测试版 Release（含 tag），`--prune-above=<ver>` 删版本号大于该值的 | `node scripts/gh-release.js`（**出包 + publish-gh 之后立刻跑**）或 `--all` 补历史 |
| `scripts/check-changelog-quotes.js` | 改完 changelog **先跑它**：文案行必须恰好 2 个半角双引号（正文用「」），否则整个文件语法错 | `node scripts/check-changelog-quotes.js` |
| `scripts/package.js` | 只打包 zip + `latest.json`（门禁 + 真机回归也在这一步） | `node scripts/package.js` |
| `.github/workflows/release.yml` | **已停用（2026-11-11）**：原为「打 tag 自动发布」，因与本地发布抢同一份字节、必撞「同名版本禁止覆盖」闸，现改为**只走本地发布**（见上节）。文件保留作历史，恢复时要先启用 workflow 并停掉本地 publish | 无（不要再用它发版） |

> **Release 的"最新版"口径**：`gh-release.js` 把**当前 manifest 版本**建成正式 Release（不带 pre-release 标记），
> 否则 Releases 页的「Latest」会停在很久以前那个版本上（实测踩到：Latest 一直显示 v1.6.12）。
> 历史版本仍是 pre-release。测试线换到 1.99.x 之后，**2.x 的旧测试版 Release 属于无效内容**
> （版本号比最终要落的稳定版 2.0.0 还大，留着只会让人以为"还有更高的版本"），已用
> `node scripts/gh-release.js --prune-above=1.99.99.15` 清掉（先 `--dry` 看一眼要删什么）。

### 发布事务与 Release 附件白名单（2026-12-15 起，失败不放行）

- **测试版签名是硬前置**：`release-beta.js` 拿不到浏览器或没产出 crx 时直接非零退出，**不写**新的 `latest-beta.json` / `update-beta.xml`、**不打** tag。历史上“只剩 zip 也可发”的路径不再成立。
- **稳定版晋级失败即中止**：`release.js --promote` 调用 `release-beta.js` 失败时稳定版不再继续。同号测试通道的硬闸 `assertBetaAligned` 会核对：`latest-beta.json` 的 version、同号 beta zip 的真实 sha256、beta crx **包内 manifest** 的版本与测试通道标记（`update_url` 指向 `update-beta.xml`）、`update-beta.xml` 的 version 与 codebase；任一项不对就不能出稳定版。
- **发布后线上自检不能被降级成警告**：`publish-gh.js` 推送完会跑 `check-channels.js --live --deep`；线上清单/XML/产物不一致、拉取失败或超时（单次请求 15s 上限）都会让发布命令以非零退出，提示“内容可能已推送，但验收未通过”。仍需人工等 CDN 后重跑核对。
- **附件白名单（`scripts/release-assets.js`）**：
  - 测试版 Release **只允许** `keyword-highlighter-beta-v<版本>.crx` + `.zip` 且包内是 beta 版本；磁盘上/线上出现稳定包或其他附加文件一律拒绝。
  - 稳定版 Release **必须**带自己的稳定 crx（版本化路径优先，或无版本号扁平的 `keyword-highlighter.crx`，但包内版本必须等于本次版本且不是 beta 包），并**必须带同版本**的 beta crx + zip 用于拉齐测试版本线；稳定 zip 若本次产出则可带，否则不得出现。文件名对但包内版本错、稳定包标了 beta、测试包标了稳定都会失败。
  - **幂等但严格**：已有同名且大小/摘要与本地一致的附件跳过；同名但内容不同、状态未 uploaded、白名单外附加件都直接失败，不覆盖旧件。缺失附件逐个上传；HTTP 非 2xx、网络异常、201 但 state 非 uploaded 都记录失败，最终会重新 GET Release 按线上附件再次对账，所有错误累计后使 `gh-release.js` 退出码非 0。
- `scripts/check-channels.js` 的“测试通道 crx 更新源允许落后于 zip 清单”旧例外已取消：两条通道本地与线上都要求 XML 与清单版本一致；`--deep` 只认线上清单的 sha256，缺声明不再回退本地哈希；HEAD 失败或挂起不再当作通过。
- 故障注入回归在 `tests/specs/release-gates.test.js`（本地合成合法/错版 ZIP+CRX3、假 GitHub API、本地模拟 Pages 子进程），运行 `node tests/run.js`。

### release.js 参数

| 参数 | 含义 |
|---|---|
| `--channel beta` | **已移除（2026-10-05）**：本脚本只发稳定版，传它**直接报错**并指路（绝不静默当成"发稳定版"）。测试版唯一实现是 `scripts/release-beta.js`（CI 也走它，见 `release.yml:126`） |
| `--channel stable` / `--promote` | 发稳定通道（写 `latest.json` + `update.xml`）。**发版必须用 `--promote`**：它顺带跑 `release-beta.js --skip-gates` 出同号测试包；只写 `--channel stable` 会被 `requireBetaSameVersion` 硬闸**直接中止**（2026-11-26 事故：测试通道停在旧号，装测试版的人收不到这一版） |
| `--with-crx` | 已无意义（旧参数，静默忽略）：稳定通道总是打 crx；测试版 crx 由 `release-beta.js` 出 |
| `--key <pem>` | 指定签名密钥（默认 `release/key.pem`；**必须与线上同一把**） |
| `--no-crx` | **已移除（2026-10-05）**：发版一律出 crx（它是唯一交付物），传它**直接报错**并指路 |
| `--with-zip` | 额外把 zip 放进 `release/`。**默认不产出**：zip 只在明确要的时候才给；不带它时 `latest.json` 的 `zip`/`sha256` 留空（站点不会多一个 404 地址，`publish-gh.js` 的预检也不会因缺文件中止） |
| `--skip-gates` | 跳过门禁（仅重打产物时用） |

### 一条命令从零到上线

```bash
# 测试版（release-beta.js 出测试版 zip + crx + latest-beta.json + update-beta.xml）
node scripts/release-beta.js
node scripts/publish-gh.js --beta-only --skip-assets   # 站点资产有变时去掉 --skip-assets
GH_TOKEN=… node scripts/gh-release.js                  # 建 v<ver>-beta Release（pre-release）

# 测好后晋级稳定版（同一个版本号，走另一条通道）
node scripts/release.js --promote --key release/key.pem   # --promote 必带：同时出同号 beta 镜像
node scripts/publish-gh.js

# 如果稳定版漏了 beta 镜像（正常已被硬闸拦住）——补发：
node scripts/release-beta.js --skip-gates
node scripts/publish-gh.js --beta-only --skip-assets
GH_TOKEN=… node scripts/gh-release.js
```

> 测试版与稳定版是**两个扩展**（各自 ID、各自 storage、各自更新源）——晋级不会自动搬过去，
> 测试者需要卸载测试版再装正式版（装之前先从正式版把关键词导出 JSON、装好再导入）。

### ⚠️ 一个必须知道的坑：重新打包 = 不同字节

zip 里带时间戳，**同一次构建重新打包，哈希也会变**。所以：

- `latest.json` 里的 `sha256` 只对**那一次打出来的那个文件**有效；
- **不要**在打包之后单独跑 `update-config.js` 指向另一个包 —— 哈希会对不上，用户端校验会直接拒绝 ✗；
- 正确顺序永远是：**打包 → 立刻生成配置（release.js 已经这么做了）→ 上传同一批文件**；
- 反过来也成立：已经上传的包不要重新打，否则线上清单与线上文件会不一致。
## 发版事务护栏（前两道在脚本内自动执行，tag 由收尾脚本确认）

三条闸的理由只有一个：**线上任何一版都必须能用某个提交复现**。2026-10-29 的 2.0.7.2 事故是三条同时缺位的产物——脏树发版、同名版本重发顶掉、发完不打 tag，最后只能从 gh-pages 的 zip 逆向还原 15 个文件。现在前两道在出包前把关；tag 不再由出包脚本提前创建，而由 `release-finalize.js` 在发布成功后补全并做三方核对。

| 闸 | 什么情况下拒绝 | 应急开关 |
|---|---|---|
| ① 工作树干净 | `git status --porcelain --untracked-files=no` 有任何输出即中止（未跟踪的新文件不算，产物本来就新写） | `--allow-dirty`（不建议） |
| ② 版本号未被占用 | 线上清单里已有**同版本号**⇒ 拒绝覆盖；线上版本**比本地新**⇒ 拒绝（先同步） | `--allow-reuse` |
| ③ 发布成功后收尾 tag | 产物提交并推送、线上清单发布、Release 建好后运行 `finalize-release.js`：本地 annotated tag 与远端 peeled tag、GitHub Release target 必须都指向同一个发布提交；远端被 GitHub 自动建的轻量 tag 可幂等升级为 annotated。**指向别的提交一律红灯**，不提供自动挪 tag 的应急开关 | 同提交重跑幂等；`--check` 只核对 |

> ② 看的清单：稳定版 `latest.json`、测试版 `latest-beta.json`。读不到线上清单时**不阻断**，只打印⚠️——网络断掉不该让人发不了版，但要让人知道这条闸这次没生效。

## 怎么发测试版

```bash
node scripts/bump-version.js beta     # 先把版本号推一格（多轮测试版每轮都做）
node scripts/release-beta.js          # 产出 release/keyword-highlighter-beta-v<ver>.{zip,crx}
                                      #   + release/latest-beta.json + release/update-beta.xml
node scripts/publish-gh.js --beta-only --skip-assets   # 推 gh-pages（需要 GH_TOKEN）
GH_TOKEN=… node scripts/gh-release.js                  # 建 v<ver>-beta Release + 挂 zip/crx
```

测试者这边：打开扩展弹窗 → 点「🔀 稳定版」→ **再点一下确认** → 切到「测试版」。
（2026-10-05 起插件入口**不再有线上更新**：没有「检查更新」按钮、没有提示条、没有下载；
这个开关只把选择写进本机 `chrome.storage.local.khUpdateChannel`，升级始终由浏览器自己的 crx 自动更新通道完成。）

### 发布前手工一步：OCR 有改动时跑三个真机探针（票 #15 的过渡期口径）

票 #15 原定「独立 `score.js --gate`」，但实现轮**没有落这个文件** —— 那两个职责由下面三个**真机探针**分别承担
（`node scripts/package.js` 因此仍**不接** OCR 关卡）。它们都在**工作区根**（不是扩展目录）跑，都会打印数字但
**都没有 `--gate` 退出码**，判读靠人工核对下表：

```bash
cd F:\harness\高亮词插件                      # 工作区根，不是 work\keyword-highlighter
node _e2e/probe-s3-quality.js                # 22 例真样张质量（构造式真值，≥20 张样张那条的落点）
node _e2e/probe-s1c-accept.js                # 长图 1080×8000 / rot90·180·270 / EXIF 6·8
node _e2e/probe-s2d-thresholds.js            # 耗时阈值 ⓪①…⑥（含「我方开销 ≤200ms」）
```

| 探针 | 通过读数（2026-10-06 实测） |
| --- | --- |
| `probe-s3-quality.js` | **22/22 关键词命中**、艺术字 6/6、中位 ≈770ms（109 真机同样 22/22） |
| `probe-s1c-accept.js` | 长图 `lines=200/230`、3/3 关键词、乱码 0、≤15s；rot90/180/270 **3/3**；EXIF 6/8 **2/2** |
| `probe-s2d-thresholds.js` | ⓪ ≤300ms ／ ① ≤10s ／ ② ≤1.0s ／ ③ ≤5s ／ ④ ≤1.5s ／ ⑥ ≤200ms 全绿 |

- 每个探针都是**冷 profile**（`_e2e/harness.js` 每次 `mkdtemp` + 退出即删）⇒ 每次都要重下 **6.27MB 模型**；
  ① 那条是**网络口径**（模型下载+校验+初始化 ≤10s），实测 7.9–10.2s 横跨线上线 —— **不达标先怀疑网络，再怀疑代码**
  （`IMPL-LOG.md` S3 段记过一次「22 例齐刷刷『语言包未就绪』≠ 代码回归、原样重跑即 22/22」）。
- 长图那条判据是**两条同时成立**：「≤15s」且「200/200 行」——「快但行不全」＝未达标（acceptance-15 §2）。
- 探针**不进默认回归**（对 `tests/` 的增量 0 秒）；单测与 meta-check 仍是每版必跑的门禁。

## 测好之后晋级稳定版

```bash
node scripts/release.js --promote             # 同一份构建，改发到 latest.json + update.xml
node scripts/publish-gh.js
```

> **硬规则（2026-12-01 用户口径）**：发稳定版**必须**带 `--promote`，把测试通道拉到**同一版本**。
> 两条通道是两个扩展（不同 ID / 不同 update_url），稳定版发得再对也碰不到测试版用户；
> 漏了就会出现「装了测试版的人永远收不到这一版」。
> - 发版命令：`node scripts/release.js --promote --key release/key.pem`（`--promote` 的 1b 步自动出同版本 beta 包）。
> - 硬闸：`--promote` 子进程失败直接中止；出包后核对 beta zip 摘要、beta crx 包内版本/通道、`latest-beta.json` 与 `update-beta.xml` 的版本/codebase，不一致**直接中止**（不再只告警）。
> - 发布后核对：`latest-beta.json` 与 `latest.json` 必须同版本；`node scripts/check-channels.js --live` 两通道都应 ✓。
> - Release 附件：稳定版 Release 必须包含自己的稳定 crx + 同版本的 beta crx/zip（拉齐测试版本线）；同版本 beta crx/zip **挂在稳定版 Release 里**，不单独再建 `v<ver>-beta` 预发布。测试版 Release 只能挂测试版自己的 crx/zip，不得混入稳定包。`gh-release.js` 上传后二次对账失败会非零退出。

`--promote` 等价于 `--channel stable`：会更新 `latest.json`（**默认只有 crx 字段**）与 `update.xml`（crx 自动更新源），
并顺带跑一次 `scripts/release-beta.js --skip-gates`，把**同版本号的测试包**也留在 `release/` 里（历史沿用）。
**注意**：更新 `update.xml` 需要**当初发布时那把 `key.pem`**（扩展 ID 由它决定，换密钥 Chrome 会拒绝更新）：

```bash
node scripts/release.js --promote --key D:\path\key.pem
```

没有密钥时脚本会**主动中止**并说明原因，不会用错密钥打出无效 crx。

## 多轮测试版（测好几轮再晋级）——注意事项

**更新是按"版本号变大"判断的**：所以每发一轮测试版，都必须先把 `manifest.version` 往上推一格 ✗，
否则已经装了上一轮测试版的人会看到「已是最新」，永远收不到新一轮。

```bash
node scripts/bump-version.js beta       # 2.1.0 → 2.1.0.1（只动第四位；每轮测试版都做一次）
node scripts/release-beta.js            # 注意：真浏览器全量回归是发版必过项；仅应急可显式加 --allow-non-green（发布说明标非绿灯）
node scripts/publish-gh.js --beta-only --skip-assets
```

| 轮次 | manifest.version | 发到 | 谁收到 |
|---|---|---|---|
| 测试 #1 | 2.1.0.1 | `latest-beta.json` + `update-beta.xml` | 装了**测试版那个扩展**的人（自动更新走测试版自己的 crx 源） |
| 测试 #2 | 2.1.0.2 | 同上 | 同上 |
| 测试 #3 | 2.1.0.3 | 同上 | 同上 |
| **晋级** | **2.1.1**（`bump-version.js release`） | `latest.json` + `update.xml` | 全体正式版用户（**测试版用户要手动换装**，见上文"另一个扩展"） |

### 两条铁律

1. **发测试版永远只写 `latest-beta.json` + `update-beta.xml`** —— `scripts/release-beta.js` 已经保证这点：
   它不碰 `latest.json` / `update.xml`。所以稳定用户与正式版的 Chrome 自动更新完全不受影响 ✓
2. **晋级时用"最后一个测试版的版本号"** —— 若改用更小的号（例如拿 2.1.1 去晋级、而测试版已经到 2.1.3），
   装了 2.1.3 的测试者会被判成「已是最新」，永远收不到稳定版 ✗

### 版本号不变量（三道代码门，已 fail-closed）

唯一硬约束：**稳定版号必须 > 线上测试版号**（否则装过测试版的人永远收不到稳定版 —— 浏览器不降级）。
它不靠人记，靠三道代码门兜住：

1. **`release.js` 发稳定通道前对比线上 `latest-beta.json`**：比它低 ⇒ `die` 中止。
   **取不到线上测试版版本（镜像挂了 / 网络不通）也中止** —— 2026-10-04 起 fail-closed，
   以前这里只打一行「跳过回退检查」就继续发，等于把铁律交给运气 ✗。
   确实要强行发（只面向全新安装渠道）⇒ 显式加 `--force-version`。
2. **CI 的「版本段数闸」**（`release.yml`）：稳定通道要求三段号 `x.y.z`，测试通道要求四段号 `x.y.z.w`
   —— 挡住「把四段测试号当稳定版推给全体」这类事故。
3. **`scripts/check-channels.js` 的版本不变量**（CI 发布前必跑）：**测试版前三段不得高于**当前稳定版前三段
   （相等＝正线 `2.0.1 → 2.0.1.1 → …`；更低＝旧线，无害）。这道门守的是**反方向**：
   测试版一旦跨到下一个稳定版的前缀（稳定版才 2.0.1 却发了 2.0.2.1），装过它的机器就永远收不到 2.0.2。
   落点：CI 的「校验两条更新通道」步在 `peaceiris` 部署**之前** ⇒ 判失败即拒绝发布。
   （发布前先跑 `node scripts/sync-mirrors.js`，避免仓库镜像落后于线上导致误判。）

配套记法：`node scripts/bump-version.js release` 从测试版号**跳三段号的第三位**
（`2.0.1.1 → 2.0.2`），所以「测试版永远在下一个稳定版之下」这个不变量**由造号规则自己保证**；
下一轮测试版再从 `2.0.2.1` 起 ✓。反过来，`bump-version.js beta` 只动第四位（`2.0.2 → 2.0.2.1`），
也永远追不上下一格稳定版 ✓。

### 测试者怎么切通道 / 切回

- **装了「测试版」那个扩展的人不用切**：那个包被 `version_name = "x.y.z beta"` 钉死在测试通道，
  弹窗里的通道徽标是**只读**的（显示「🔒 测试版」），它的自动更新走 `update-beta.xml`。
- **只有正式版扩展**才需要切：扩展弹窗 → 点「🔀 稳定版」这个按钮（**两次点击制**：第一次只问
  「❓ 切到测试版？」，第二次才真的写盘；6 秒不点自动取消）。它只影响本机，存在
  `chrome.storage.local.khUpdateChannel`。**切换本身不下载任何东西** —— 它只改变本机记录；
  装/升级始终由浏览器按各自的 crx 更新源完成（稳定版读 `update.xml`，测试版那个包读 `update-beta.xml`）。
- 想换成测试版**那个扩展**（另一个 ID、另一条自动更新源），得去首页手动装它，不是切一下开关就行。
- 切回稳定版后，若本机版本号比线上稳定版高（装过四段测试号），会显示「已是最新」——这属于正常，
  等正式版版本号追上来即可。
## 每次发版后自检（30 秒）

1. 打开对应清单：`…/latest.json` 或 `…/latest-beta.json`，`sha256` 应与本地 `release/` 里的一致
   （稳定版默认只发 crx ⇒ `zip`/`sha256` 是空的，属正常；加了 `--with-zip` 才两者都有）；
2. 稳定版另看 `…/update.xml`、测试版看 `…/update-beta.xml`：`version` 应是新版本、
   `codebase` 指向线上那个带版本号的 crx（测试版的是 `keyword-highlighter-beta-v<ver>.crx`）；
3. 稳定版 crx 真的能装：下载 `codebase` 那个文件，拖进浏览器，扩展详情页版本号应变成新版本；
4. GitHub Pages 有 CDN 缓存，最长可能几十分钟才生效，属正常；
5. OCR 语言包在站点上与清单对得上：`node scripts/check-lang.js --live`
   （逐包核对 `bytes` + `sha256`；清单是"体积/sha256 唯一真源"，2026-10-05 就是靠这道对账
   发现两份高精度包的 `bytes` 记错了 —— 用户会在设置页看到错的下载体积）。

## 安全约定（已由代码兜底）

- 交付包**永远不含** `key.pem` / `*.key` / `*.crx`（`scripts/package.js` 的排除规则 + meta-check 红线）；
- 发布器只写 `gh-pages` 分支、只读 `release/`、拒绝上传任何密钥文件、用 `base_tree` 保留站点现有文件；
- 私钥只应存在于本机 `release/key.pem`（正式版）与 `release/key-beta.pem`（测试版），
  或 CI 的 Secret（`KH_KEY_PEM` / `KH_KEY_BETA_PEM`）里 —— 换密钥 = 改扩展 ID = 已装用户永远收不到更新 ✗。

---

## 附：让"非商店扩展"在 Edge / Chrome 上自动安装 + 自动更新（已实测跑通）

**重要更正**：本文件早期版本里写过"Edge 不可能做非商店扩展的强制安装" ✗ —— **这个结论是错的** ✗。
错在只试了 `ExtensionInstallForcelist`（它确实会被 Edge 判 `[BLOCKED]`），而**真正生效的是另一个键**：

| 注册表键 | Edge | Chrome | 说明 |
|---|---|---|---|
| `HKLM\SOFTWARE\<厂商>\<浏览器>\Extensions\<ID>\update_url` | **✓ 生效** | **✓ 生效** | ★ **就是它让浏览器自动安装并持续更新**（"传统外部扩展"机制） |
| `HKLM\SOFTWARE\Policies\<厂商>\<浏览器>\ExtensionInstallAllowlist\<槽位>` | ✓ 需要 | ✓ 需要 | 非商店扩展必须进白名单，否则会被拒装 |
| `HKLM\SOFTWARE\Policies\<厂商>\<浏览器>\ExtensionInstallForcelist\<槽位>` | ✗ 显示 `[BLOCKED]`（无害） | ✓ 有效 | Edge 上留着不影响；Chrome 上它是主力 |

其中 `<厂商>\<浏览器>` 取 `Microsoft\Edge` 或 `Google\Chrome`；`Extensions` 键还要在
`WOW6432Node` 下再写一份（32 位视图）—— 两个都写才不会因浏览器位数不同而漏。

### 一键脚本（仓库/站点里的 `kh-autoupdate.bat`）

```
双击（会自动请求管理员）→ 菜单选择：
  [1] Edge   + 测试版      [2] Edge   + 稳定版
  [3] Chrome + 测试版      [4] Chrome + 稳定版
  [5] 两浏览器 + 测试版     [6] 全部（两浏览器 × 稳定版 + 测试版）
  [7] 卸载（移除我们所有条目）   [8] 状态
命令行：kh-autoupdate.bat install <edge|chrome|both> <stable|beta|all>
        kh-autoupdate.bat status | remove
```

约定：**槽位 8 = 稳定版、9 = 测试版** —— 绝不改动其它扩展的条目 ✓。
写完后**完全退出浏览器再启动** → 扩展会自动装上，之后线上发版即自动更新 ✓。

这个 `.bat` 的**唯一权威副本是 `scripts/kh-autoupdate.bat`**：本地发布时由 `scripts/publish-gh.js`
把权威副本同步进 `release/`；CI 路径两条通道各管一次（稳定通道由 `release.js` 同步，测试通道由工作流
显式补拷，见 `release.yml:127-129`），并在发布到 gh-pages 前断言两者 sha256 相同、不同即失败 ——
所以 gh-pages 上的副本不会在 CI 路径下悄悄冻结在旧版本。

### 三个坑（都踩过）

1. **`.bat` 必须 ASCII 内容 + CRLF 行尾** ✗ —— 中文内容会随控制台代码页解析错乱，
   纯 LF 行尾会被 cmd 拆行（实测报出"半个单词"的怪错）。所以脚本里所有提示都是英文，
   要中文名**直接重命名文件**即可（内容不引用自身文件名）。
2. **卸载会删除扩展自己的 storage** ✗（关键词/分组会丢）—— 卸载前先到设置页导出 JSON 备份。
3. **同一 ID 的"解压加载"版本会盖过 crx 版本** ✗ —— 若 `edge://extensions` 里还留着
   「已解压的扩展程序」那条，运行中的代码是它，自动更新装了也看不出效果；
   要纯自动更新链路，先移除那条解压加载的。


### 2.0.21.8：体积上限从 22 MB 抬到 23 MB

加入 zxing-cpp reader wasm（919 KB，二维码 jsQR 失败后的兜底解码器）后，解压包实测
22.17 MB，超过原 22 MB 上限。这个 wasm 是用户明确要求解决「手机能扫、扩展扫不出」的
必要依赖，且只在 jsQR 失败后才加载；因此把 `SIZE_TOTAL_MAX` 抬到 23 MB，留约 0.8 MB
余量。**再要加模型/大文件，必须重新评估，不许拿这 0.8 MB 当默认空间。**

### 2.0.24.9：体积上限从 23 MB 微调到 23.1 MB

v2.0.24.8 发布后解压包已贴到 23.00 MB（距 23 MB 仅约 0.3 KB）。2.0.24.9 的 AI 深查
缓存串行合并与生命周期护栏只新增约 8 KB 源码（后台单写队列、页面取消/销毁清理、
跨帧 storage 增量刷新及回归），没有引入新的模型/运行时/静态资源；因此把
`SIZE_TOTAL_MAX` 微调到 23.1 MB（实测约 23.01 MB，余量约 0.09 MB）。仍只留给源码与
小型必要逻辑，再要加模型或大资源必须重新评估。

### 2.0.29：体积上限从 23.1 MB 微调到 23.15 MB

v2.0.29 修复 PDF 抓取与用户操作隔离，只在后台、抓取与协议三处新增约 5 KB 源码与
单测，未引入新的模型/运行时/静态资源；打包实测 23.10 MB 已超原 23.1 MB 上限不足
5 KB。因此把 `SIZE_TOTAL_MAX` 微调到 23.15 MB，余量约 0.05 MB，仍只留给源码与
小型必要逻辑；再要加模型或大资源必须重新评估。
