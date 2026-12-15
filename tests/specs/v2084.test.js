/* tests/specs/v2084.test.js — 2.0.8.4 历史需求的现存自动化守卫（T-06 校正声明）
 * 实际注册 4 例：
 *   1. 重要笔记：源码级核对单卡收起入口/状态/样式接线（不等于真机交互回归）；
 *   2. AI：normalizeAi 只保留现行字段、不输出旧 Key（纯函数行为）；
 *   3. AI：load 迁移物理清除历史明文旧 Key、保留九问 Key（存储行为）；
 *   4. AI：后台 ai.js 唯一出站口接线（源码级守卫，不等于真实网络端到端）。
 * 未在本文件覆盖且不冒称有覆盖：需求①贴边重建、需求②滚动/数据变化钉住不跳、需求⑤在线推荐词解析。
 * 本文件不注册空 suite；缺口的浏览器/端到端回归由体检整改专项补充。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

module.exports = async function run() {
  const { KH } = require('../bootstrap');
  const C = KH.Config;

  /* ==================== 重要笔记：仅源码接线守卫 ==================== */
  suite('v2.0.8.4 · 源码守卫：重要笔记单卡收起接线（非浏览器行为回归）');





  await test('★ 浮窗单卡收起：源码核对按钮、状态、隐藏样式与文案来源', () => {
    const src = read('src/features/important-note.js');
    truthy(/this\.addFoldBtn\(headEl, item\);/.test(src), '新建卡要挂收起按钮');
    truthy(/this\.applyCardCollapsed\(el, item\);/.test(src), '复用与新建都要落收起态（复用旧卡也得跟上）');
    truthy(/\.khin-item\.khin-folded \.khin-item-note \{ display: none; \}/.test(src), '收起 = 正文不占位');
    truthy(/this\.collapsedNotes\.has\(/.test(src), '状态按 note 文本挂面板侧（不是挂在会被重建的 head 上）');
    truthy(typeof KH.OcrCopy.VIEW.cardCollapse === 'string' && typeof KH.OcrCopy.VIEW.cardExpand === 'string',
      '两句悬停说明必须在文案真源 VIEW 里');
    falsy(/收起这张卡片/.test(src), '面板不许自己写这句中文（文案单源）');
  });

  /* ==================== AI：配置与存储行为 ==================== */
  suite('v2.0.8.4 · AI 配置归一与历史存储迁移（行为回归）');

  await test('★ 配置归一：只保留现行 AI 字段，旧 OpenAI 兼容字段不再产出', () => {
    const legacy = { enabled: false, provider: 'deepseek', baseUrl: 'https://old.test/v1', model: 'old-model', apiKey: 'sk-old-secret', system: 'old prompt', maxTokens: 9999, mode: 'api', channel: 'jiuwen', taiji: { account: 'u1' }, jiuwen: { baseUrl: 'https://intra.test/v1', apiKey: 'jw-key', model: 'm' } };
    const d = C.normalizeAi(legacy);
    eq(Object.keys(d).sort().join(','), 'channel,enabled,jiuwen,taiji', '只产出消费方读取的字段');
    eq(d.enabled, false); eq(d.channel, 'jiuwen');
    eq(d.taiji.account, 'u1'); eq(d.jiuwen.apiKey, 'jw-key', '九问现行 Key 必须保留');
    falsy(JSON.stringify(d).includes('sk-old-secret'), '旧 API Key 不得残留');
    eq(Object.keys(C.defaults.ai).sort().join(','), 'channel,enabled,jiuwen,taiji');
    eq(C.normalizeAi({ channel: 'custom' }).channel, 'taiji', '历史 custom 归到默认');
    eq(C.normalizeAi({ channel: 'broken' }).channel, 'broken', '未知通道路由保留给后台 fail-closed');
  });

  await test('★ 历史存储的旧 AI Key 读取时自动清除，九问 Key 保留，并留下一次性告知标记', async () => {
    await chrome.storage.local.set({ ai: { provider: 'deepseek', apiKey: 'sk-disk-secret', baseUrl: 'https://old.test', channel: 'taiji', taiji: { account: 'a' }, jiuwen: { baseUrl: 'https://intra.test', apiKey: 'jw-keep', model: 'm' } }, migrated: { ocrEngine: false } });
    const r = await C.load();
    falsy(JSON.stringify(r.config.ai).includes('sk-disk-secret'));
    eq(r.config.ai.jiuwen.apiKey, 'jw-keep');
    eq(r.config.migrated.aiCleanup, true);
    const disk = await chrome.storage.local.get(['ai', 'migrated']);
    eq(Object.keys(disk.ai).sort().join(','), 'channel,enabled,jiuwen,taiji', '磁盘旧字段已物理清除');
    falsy(JSON.stringify(disk).includes('sk-disk-secret'));
    eq(disk.ai.jiuwen.apiKey, 'jw-keep');
    const again = await C.load();
    eq(again.config.migrated.aiCleanup, true, '用户确认前提示标记保留');
  });



  await test('★ 后台是唯一请求出口：交给太极AI 通道（OpenAI 兼容那套已随 API 通路删除）', () => {
    const src = read('background/ai.js');
    /* 【2.0.16.4】用户原话「只保留太极 AI，其余 AI 接口和调用路径全部移除」⇒ 这里不再拼
     * OpenAI 兼容端点、不再带 Bearer；ai.js 只做「读配置 → 交给 KhTaiji」这一件事。 */
    truthy(/self\.KhTaiji\.chat\(payload\)/.test(src), '唯一出站口是太极AI 通道');
    /* 【2.0.16.5】AI 审核通道（Cloudflare Workers AI）已整条删除，ai.js 只剩太极AI 门面；
     * 这些断言继续盯着「不许把 OpenAI 兼容那套拼装重新加回来」。 */
    falsy(/endpointOf\s*\(/.test(src), 'OpenAI 兼容端点拼装必须已删除');
    falsy(/Bearer ' \+ ai\.apiKey/.test(src), 'Bearer 拼装（API 通路特征）必须已删除');
    falsy(/Authorization = 'Bearer ' \+ ai\.apiKey/.test(src), 'Bearer 拼装必须已删除（没有 apiKey 了）');
    truthy(/self\.KhAi = AI;/.test(src), '后台模块必须挂到 self（service worker 可用）');
    falsy(/console\.(log|warn|error)[^\n]*apiKey/.test(src), '不许把 Key 打进日志');
    const sw = read('background/service-worker.js');
    truthy(/importScripts\([^)]*'ai\.js'/.test(sw), 'service worker 要加载 ai.js');
    truthy(/\[MSG\.AI_CHAT\]: \(msg\) => self\.KhAi\.chat/.test(sw), '消息要路由到 KhAi.chat');
    eq(KH.MSG.AI_CHAT, 'kh:ai:chat', '协议常量单源（业务代码不许硬编码消息名）');
  });


  /* 需求⑤在线推荐词解析不在本文件覆盖，不保留空 suite 冒称覆盖。 */



};
