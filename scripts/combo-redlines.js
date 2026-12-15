'use strict';
/* A-06：组合词静态红线的源码分析器（纯函数，meta-check 与回归共用）。
 * 先去掉注释、字符串、模板字面量与正则字面量，再检查真实代码调用，
 * 避免“注释/字符串里写了 API 名就假绿”或“注释里举例子就假红”。 */

function stripJsNoise(src) {
  const s = String(src || '');
  let out = '';
  let i = 0;
  let regexAllowed = true;
  const regexPrevKeywords = new Set(['return', 'typeof', 'case', 'delete', 'void', 'throw', 'in', 'of', 'new', 'yield', 'await', 'else', 'do', 'instanceof']);
  const n = s.length;
  while (i < n) {
    const ch = s[i];
    const nx = s[i + 1];
    if (ch === '/' && nx === '/') {
      while (i < n && s[i] !== '\n' && s[i] !== '\r') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && nx === '*') {
      i += 2;
      while (i < n && !(s[i] === '*' && s[i + 1] === '/')) {
        if (s[i] === '\n') out += '\n';
        i++;
      }
      i = Math.min(n, i + 2);
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < n && s[i] !== quote) {
        if (s[i] === '\\') i += 2;
        else {
          if (s[i] === '\n') out += '\n';
          i++;
        }
      }
      i++;
      out += "''";
      regexAllowed = false;
      continue;
    }
    if (ch === '/' && regexAllowed) {
      /* 正则字面量：跳过字符类里的 /，并保留行数无关紧要。 */
      i++;
      let inClass = false;
      while (i < n) {
        const c = s[i++];
        if (c === '\\') { i++; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
        else if (c === '\n') break;
      }
      while (i < n && /[a-z]/i.test(s[i])) i++;
      out += ' /r/ ';
      regexAllowed = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(s[j])) j++;
      const word = s.slice(i, j);
      out += word;
      i = j;
      regexAllowed = regexPrevKeywords.has(word);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z._]/.test(s[j])) j++;
      out += s.slice(i, j);
      i = j;
      regexAllowed = false;
      continue;
    }
    out += ch;
    i++;
    if (/\s/.test(ch)) continue;
    if (/[([{,:;=!&|?+\-*%^~<>]/.test(ch)) regexAllowed = true;
    else if (ch === ')' || ch === ']' || ch === '}') regexAllowed = false;
    else regexAllowed = false;
  }
  return out;
}

function analyzeComboSources(combo, cells) {
  const c = stripJsNoise(combo);
  const t = stripJsNoise(cells);
  const issues = [];
  if (/new\s+RegExp\s*\(/.test(c)) issues.push('src/features/combo/combo.js：出现了自建正则（必须用内核 util.matchKeyword 的匹配口径）');
  if (!/(?:util|U)\.matchKeyword\s*\(|\.matchKeyword\s*\(/.test(c)) issues.push('src/features/combo/combo.js：没有调用内核 util.matchKeyword（匹配口径必须单源）');
  if (/for\s*\([^)]*\bof\b[^)]*\)\s*\{[\s\S]{0,160}?\.exec\s*\(/.test(c)) issues.push('src/features/combo/combo.js：还有自建的 exec 遍历循环（匹配必须交给内核）');
  if (/\bcreateTreeWalker\s*\(/.test(t)) issues.push('src/features/combo/cells.js：自建了文本节点过滤器（必须委托 Scanner.util.textNodesIn）');
  if (!/(?:util|U)\.textNodesIn|Scanner\.util/.test(t)) issues.push('src/features/combo/cells.js：没有委托内核 textNodesIn（"哪些文本可扫描"必须单源）');
  return issues;
}

module.exports = { stripJsNoise, analyzeComboSources };
