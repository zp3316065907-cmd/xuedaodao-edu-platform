// 从前端 script.js 中提取完整演示数据，供 seed 全量灌入 MySQL
const fs = require('fs'), vm = require('vm'), path = require('path');
const dir = __dirname;
const srcPath = path.join(dir, '..', '_site_src', 'script.js');
let src = fs.readFileSync(srcPath, 'utf8');
const marker = '/* ==================== 状态 ==================== */';
const idx = src.indexOf(marker);
if (idx < 0) throw new Error('marker not found');
src = src.slice(0, idx);
src += '\nglobalThis.__DATA__={COURSES,JOBS,ORDERS,TEACHERS,USERS,ME,MY_ORDERS,MY_APPLICATIONS,LEARN_HISTORY};';
const ctx = {
  console, TextEncoder, setTimeout, clearTimeout,
  crypto: require('crypto').webcrypto,
  window: { crypto: require('crypto').webcrypto },
  document: { querySelector: () => null, querySelectorAll: () => [] },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  location: { origin: 'http://127.0.0.1:8000' },
  fetch: () => Promise.resolve({ json: () => Promise.resolve({}) }),
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx, { filename: 'script-data.js' });
const out = path.join(dir, 'extracted_data.json');
fs.writeFileSync(out, JSON.stringify(ctx.__DATA__, null, 2), 'utf8');
console.log('OK:', Object.keys(ctx.__DATA__).map(k => k + '=' +
  (Array.isArray(ctx.__DATA__[k]) ? ctx.__DATA__[k].length : 'obj')).join(', '));
