/* tests/specs/term-format.test.js — §6 术语与版本号格式单源（2.0.22.1）
 * ----------------------------------------------------------------------------
 * 两件收敛：
 *   ① 抓取范围不再叫 fetchScope：代码里只有 FETCH_RANGES / normalizeFetchRange；
 *      站点规则的 scope（适用范围）与 scope.js 的 @ 指向保持原名但注释分清。
 *   ② 更新日志版本号一律 `v` + 号码：changelog.js 里既有 `2.0.21.8` 也有 `v1.6.2`，
 *      上屏前由 changelog-render.js 的 labelVersion 归一，页面不各自拼前缀。
 */
'use strict';
const H = require('../harness');
const { suite, test, eq, truthy, falsy } = H;
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

function loadRender() {
  const KH = H.loadKernel();
  const code = fs.readFileSync(path.join(ROOT, 'src/ui/changelog-render.js'), 'utf8');
  new Function('window', 'document', 'globalThis', code)(global.window, global.document, global);
  return KH.ChangelogRender;
}

module.exports = function () {
suite('§6 术语与版本号格式（单源）');
  test('版本号上屏统一 v 前缀，不出现 vv', () => {
    const R = loadRender();
    eq(R.labelVersion('2.0.21.8'), 'v2.0.21.8', '无前缀补 v');
    eq(R.labelVersion('v1.6.2'), 'v1.6.2', '已有 v 不重复');
    eq(R.labelVersion('V2.0.22'), 'v2.0.22', '大写 V 归一');
    eq(R.normVersion('v2.0.22'), '2.0.22', 'normVersion 去前缀');
    eq(R.labelVersion(''), '', '空值不产出 v');
    truthy(/const ver = labelVersion\(verRaw\)/.test(fs.readFileSync(path.join(ROOT, 'src/ui/changelog-render.js'), 'utf8')),
      'entryEl 必须走 labelVersion（不许各自拼 v）');
  });

  test('抓取范围改名：FETCH_RANGES / normalizeFetchRange 单源，旧名不复活', () => {
    const KH = H.loadKernel();
    const C = KH.Config;
    truthy(Array.isArray(C.FETCH_RANGES), 'FETCH_RANGES 必须导出');
    eq(C.FETCH_RANGES.indexOf('auto') >= 0, true, 'auto 仍是合法值');
    eq(typeof C.normalizeFetchRange, 'function', 'normalizeFetchRange 必须导出');
    eq(C.normalizeFetchRange('all'), 'self+inner+outer', '旧值 all 仍平移');
    eq(C.normalizeFetchRange('outer+inner'), 'inner+outer', '组合去重且顺序固定');
    eq(C.FETCH_SCOPES, undefined, '旧名 FETCH_SCOPES 必须消失');
    eq(C.normalizeFetchScope, undefined, '旧名 normalizeFetchScope 必须消失');
  });

  test('术语口径表在 docs/README.md（工作区私有文件，缺失即红不跳过）', () => {
    const doc = path.join(ROOT, '..', '..', 'docs', 'README.md');
    if (!H.needWorkspaceFile('术语口径表', doc, 'docs/README.md 属工作区私有文件，单仓检出时这条会红。')) return;
    const md = fs.readFileSync(doc, 'utf8');
    truthy(md.indexOf('## 七、三个容易混的词') >= 0, '必须有术语口径小节');
    ['适用范围', '抓取范围', '@ 指向'].forEach(function (w) {
      truthy(md.indexOf(w) >= 0, '口径表缺词：' + w);
    });
    truthy(md.indexOf('fetchRange') >= 0, '口径表要点名 fetchRange');
  });
};
