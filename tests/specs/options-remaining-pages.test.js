'use strict';
/* 设置页余下六页（AI 助手/重要笔记/图片识别/站点规则/导入导出/帮助与隐私）静态契约
 * 只锁定“书衣案头皮肤 + 原控件/原入口一个不少”；像素观感与真实读写由 e2e/人工实拍负责。 */
const fs = require('fs');
const path = require('path');
const { test, truthy } = require('../harness');
const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

module.exports = function run() {
  const html = read('options/options.html');
  const css = read('options/options-remaining-pages.css');
  const js = read('options/options.js');

  test('余下六页：全部挂上独立皮肤作用域、书衣小标与串行样式表', () => {
    truthy(/<link rel="stylesheet" href="options-inner-pages\.css">\s*<link rel="stylesheet" href="options-remaining-pages\.css">/.test(html), '新皮肤串在书衣皮肤之后');
    for (const tab of ['ai', 'note', 'ocr', 'sites', 'data', 'help']) {
      truthy(new RegExp('id="sec-' + tab + '"[^>]*class="[^"]*kh-ip-rp[^"]*kh-rp-' + tab + '"|class="[^"]*kh-ip-rp[^"]*kh-rp-' + tab + '[^"]*"[^>]*id="sec-' + tab + '"').test(html), tab + ' 页挂载 kh-ip-rp / kh-rp-' + tab);
    }
    truthy((html.match(/class="kh-rp-eyebrow"/g) || []).length === 6, '六页各有一枚书衣小标');
  });

  test('原控件 id 全部保留：AI / 重要笔记 / 图片识别', () => {
    const groups = {
      ai: ['ai-enabled', 'btn-ai-migrate-ok', 'ai-taiji-account', 'ai-taiji-password', 'ai-taiji-login', 'ai-taiji-test', 'ai-taiji-model', 'ai-taiji-refresh', 'ai-taiji-base', 'ai-taiji-logout', 'ai-channel', 'ai-jw-base', 'ai-jw-key', 'ai-jw-model', 'ai-jw-test', 'ai-jw-save', 'ai-jw-clear', 'ai-jw-diag'],
      note: ['pf-imgSize', 'pf-noteFontSize', 'pf-notePanelWidth', 'pf-notePinOrder', 'pf-notePaged', 'pf-noteEntityCheck', 'btn-ent-all-on', 'btn-ent-all-off', 'pf-ent-sogou', 'pf-ent-shuidi', 'pf-ocrWarm', 'pf-regVerifyAuto', 'pf-policyRenderTab', 'pf-riskAuto', 'btn-risk-clear', 'btn-risk-lex-export', 'btn-risk-lex-import', 'risk-lex-file', 'risk-lex-word', 'risk-lex-note', 'risk-lex-cat', 'btn-risk-lex-add'],
      ocr: ['ocr-adv-engine', 'btn-ocr-migrate-ok', 'ocr-engine', 'ocr-adv-model', 'ocr-model-import-file', 'ocr-adv-lang', 'btn-ocr-selftest', 'ocr-import-file', 'ocr-site-input', 'btn-ocr-site-add', 'ocr-adv', 'btn-ocr-adv-copy', 'ocr-adv-merge', 'merge-add', 'ocr-adv-checkcenter']
    };
    for (const [tab, ids] of Object.entries(groups)) for (const id of ids) truthy(new RegExp('id="' + id + '"').test(html), tab + ' 缺少原控件 #' + id);
    truthy(/mkBtn\('btn-ocr-mdl-dl-' \+ slot/.test(js) && /mkBtn\('btn-ocr-mdl-import-' \+ slot/.test(js), 'OCR 四件模型的动态下载/导入按钮仍由原工厂创建');
    truthy(/mkBtn\('btn-ocr-dl-' \+ key/.test(js) && /mkBtn\('btn-ocr-import-' \+ key/.test(js), 'OCR 语言包的动态下载/导入按钮仍由原工厂创建');
  });

  test('原控件 id 全部保留：站点规则 / 导入导出 / 帮助与隐私', () => {
    const groups = {
      sites: ['sec-sites', 'btn-site-add', 'site-rule-list', 'site-disabled-list', 'legacy-site-restore'],
      data: ['exp-keywords', 'exp-site', 'exp-styles', 'btn-export-json', 'btn-export-csv', 'btn-export-xls', 'btn-share-scope', 'btn-share-copy', 'btn-share-import', 'share-code-text', 'imp-keywords', 'imp-site', 'imp-styles', 'legacy-import-restore', 'imp-disabled', 'btn-import-json', 'btn-import-csv', 'file-json', 'file-csv', 'btn-undo-import', 'rst-keywords', 'rst-site', 'rst-styles', 'rst-cache', 'legacy-reset-restore', 'rst-legacy-sites', 'btn-reset'],
      help: ['help-tabs', 'sec-misc', 'changelog-list', 'pf-pageResidualClean', 'pf-pageRebuildOnChange', 'ms-defaultCaseSensitive', 'ms-defaultWholeWord', 'ms-defaultUseRegex', 'pf-shadowDOMEnabled', 'pf-suspendInactiveTab', 'pf-scanCollapsedCustom', 'pf-changeHandling', 'pf-silent', 'pf-gap']
    };
    for (const [tab, ids] of Object.entries(groups)) for (const id of ids) truthy(new RegExp('id="' + id + '"').test(html), tab + ' 缺少原节点 #' + id);
    for (const pan of ['pri', 'fn', 'data', 'faq', 'safe', 'perf', 'about']) truthy(new RegExp('data-hpan="' + pan + '"').test(html), '帮助页保留分页 ' + pan);
  });

  test('只增加分组容器，不改业务文案与导出/导入动作', () => {
    for (const cls of ['export', 'share', 'import', 'reset']) truthy(new RegExp('class="kh-rp-block kh-rp-' + cls + '"').test(html), '数据页分组 ' + cls);
    truthy(/class="kh-rp-block kh-rp-cross"/.test(html), 'OCR 跨域说明有独立纸卡容器');
    for (const text of ['导出 JSON（3 块）', '导出 CSV（关键词 18 列）', '导出 Excel 表格（.xls）', '分享范围：全部配置', '复制分享码', '导入分享码', '撤销上次导入', '重置所选数据']) truthy(html.includes(text), '缺少原动作文案：' + text);
    truthy(/function renderSites\(\)/.test(js) && /function openSiteRule\(rule\)/.test(js) && /id="btn-site-add"|btn-site-add/.test(js), '站点规则仍走原渲染与编辑入口');
    truthy(/function renderGroups\(\)/.test(js) && /function renderAiChannelForm\(\)/.test(js) && /function renderOcr\(\)/.test(js), '动态渲染接线未被替换');
  });

  test('新皮肤 token-only，含日夜、两列桌面与三档响应式，不碰旧脚本/存储', () => {
    truthy(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(css), '新皮肤不写裸色值');
    truthy(/var\(--ws-ledger-bg\)/.test(css) && /var\(--ws-accent-soft\)/.test(css) && /var\(--ws-danger-line\)/.test(css), '纸面/强调/危险语义全部走书衣令牌');
    truthy(/\.kh-rp-note\s*\{\s*display:\s*block;\s*\}/.test(css), '重要笔记用普通文档流承载页头与配置区');
    truthy(/\.kh-rp-note \.kh-note-columns\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2/.test(css), '重要笔记桌面两列对齐');
    truthy(/\.kh-rp-note \.kh-sub-card\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*height:\s*auto/.test(css), '子卡按自身内容取高度，不被同排高卡拉出空白');
    truthy(/\.kh-rp-data\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2/.test(css), '导入导出桌面四卡两列');
    truthy(/\.kh-rp-data\s*\{[^}]*align-items:\s*stretch/.test(css), '导入导出同一排两张纸卡应等高，下沿对齐');
    truthy(/@media \(max-width: 1120px\)/.test(css) && /@media \(max-width: 900px\)/.test(css) && /@media \(max-width: 680px\)/.test(css), '三档响应式齐全');
    truthy(/@media \(max-width: 1120px\)[\s\S]*\.kh-rp-note \.kh-note-columns\s*\{[^}]*grid-template-columns:\s*1fr/.test(css), '重要笔记窄视口改为单列');
  });

  test('精简一：AI 助手说明只保留一份，独特口径不丢', () => {
    const sec = html.slice(html.indexOf('id="sec-ai"'), html.indexOf('id="sec-note"'));
    truthy(!sec.includes('AI 对话助手'), '不再保留重复的二级说明标题');
    for (const text of ['不会开任何标签页', '密码不保存，也不进导出', '模型从站点清单里自选', '纯自由对话', '不携带页面标题、网址或笔记内容']) {
      truthy(sec.includes(text), '合并后的说明缺少原口径：' + text);
      truthy(sec.split(text).length - 1 === 1, '同一口径只出现一次：' + text);
    }
    truthy((sec.match(/class="kh-sec-lead"/g) || []).length === 1, 'AI 页只留一段说明');
  });

  test('精简二：两条旧版恢复数据移入同一折叠区，控件与位置顺序保留', () => {
    const at = html.indexOf('<details class="kh-legacy-compat" id="legacy-compat">');
    truthy(at > html.indexOf('class="kh-rp-block kh-rp-reset"'), '旧版折叠区位于常规导入、重置纸卡之后');
    const seg = html.slice(at, html.indexOf('</section>', at));
    truthy(!/^<details[^>]*\bopen\b/.test(seg), '旧版折叠区默认收起');
    for (const id of ['legacy-import-restore', 'imp-disabled', 'legacy-reset-restore', 'rst-legacy-sites']) truthy(seg.includes('id="' + id + '"'), '旧版折叠区缺少 #' + id);
    for (const cls of ['export', 'share', 'import', 'reset']) {
      const start = html.indexOf('class="kh-rp-block kh-rp-' + cls + '"');
      const end = html.indexOf('<div class="kh-rp-block', start + 20);
      const stop = end < 0 ? html.indexOf('<details class="kh-legacy-compat"', start) : Math.min(end, html.indexOf('<details class="kh-legacy-compat"', start) > 0 ? html.indexOf('<details class="kh-legacy-compat"', start) : end);
      truthy(!html.slice(start, stop).includes('旧版本恢复数据') && !html.slice(start, stop).includes('imp-disabled') && !html.slice(start, stop).includes('rst-legacy-sites'), cls + ' 纸卡不再直接露出旧版恢复控件');
    }
    truthy(/\.kh-rp-data > \.kh-legacy-compat/.test(css) && /\.kh-legacy-compat-body\s*\{[^}]*grid-template-columns:\s*repeat\(2/.test(css), '旧版折叠区桌面两列布局');
    truthy(/@media \(max-width: 680px\)[\s\S]*\.kh-legacy-compat-body\s*\{[^}]*grid-template-columns:\s*1fr/.test(css), '旧版折叠区窄屏单列');
  });

  test('精简三：帮助页脚移除重复的欢迎页 / 更新日志入口，保留版本与本地数据提示', () => {
    truthy(!html.includes('id="link-welcome"'), '页脚不再保留重复的更新日志链接');
    const at = html.indexOf('<footer class="kh-foot">');
    const seg = html.slice(at, html.indexOf('</footer>', at));
    truthy(seg.includes('id="foot-version"') && seg.includes('data-kh-copy="localData"'), '页脚仍保留版本与本地数据提示');
    truthy((seg.match(/class="kh-foot-sep"/g) || []).length === 1, '去掉链接后只留一个分隔点');
  });

  test('收尾补漏：重要笔记两列独立堆叠、页头说明同排，设置页四类共享弹窗都有书衣皮肤', () => {
    truthy(/\.kh-rp-note > \.kh-rp-head\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*flex-end;[^}]*justify-content:\s*space-between/.test(css), '页头小标与标题在左、摘要说明在右同排');
    truthy(/\.kh-rp-note \.kh-rp-summary\s*\{[^}]*flex:\s*0 1 520px;[^}]*margin:\s*0 0 3px/.test(css), '摘要为右侧弹性列且底部与标题对齐');
    truthy(/\.kh-rp-note \.kh-note-col\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*12px;[^}]*min-width:\s*0/.test(css), '左右两栏各自纵向堆叠、互不拉高');
    truthy(!/\.kh-note-col\s*\{\s*display:\s*contents/.test(css), '不再拍平两栏做等高配对');
    truthy(/\.kh-rp-note \.kh-note-columns\s*\{[^}]*align-items:\s*start/.test(css), '网格顶对齐，两列按自然高度排布');
    truthy(/\.kh-rp-note \.kh-note-risk\s*\{[^}]*height:\s*auto/.test(css), '通栏风险卡不被百分比高度循环撑开');
    truthy(!/\.kh-rp-note \.kh-sub-card\s*\{[^}]*height:\s*100%/.test(css), '子卡不写百分比高度');
    for (const cls of ['kh-group-dialog', 'kh-site-dialog', 'kh-confirm-dialog', 'kh-utility-dialog']) {
      truthy(css.includes('.' + cls), '共享弹窗皮肤缺少 ' + cls);
      truthy(js.includes("classList.add('" + cls + "')") || (cls === 'kh-confirm-dialog' && read('src/ui/components/dom.js').includes("classList.add('kh-confirm-dialog')")), '弹窗没有挂上 ' + cls);
    }
    truthy((js.match(/classList\.add\('kh-utility-dialog'\)/g) || []).length === 7, '批量/分享/导入预览七处通用弹窗都须接入书衣皮肤');
  });
};
