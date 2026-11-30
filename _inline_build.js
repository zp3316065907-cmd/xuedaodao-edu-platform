// 把 4 文件站点构建为完全自包含的单文件 index.html
// 用法: node _inline_build.js <srcDir> <outDir>
const fs = require('fs');
const path = require('path');
const src = process.argv[2];
const out = process.argv[3];
if (!src || !out) { console.error('usage: node _inline_build.js <srcDir> <outDir>'); process.exit(1); }

const read = f => fs.readFileSync(path.join(src, f), 'utf8');
let html = read('index.html');
const css = read('style.css');
const sdk = read('cloud-adapter.js');
const js = read('script.js');

// 防止内联脚本内容提前闭合 <script>
const safe = s => s.replace(/<\/script/gi, '<\\/script');

const rep = (needle, replacement) => {
  if (!html.includes(needle)) throw new Error('missing placeholder: ' + needle);
  html = html.replace(needle, () => replacement);
};

rep('<link rel="stylesheet" href="style.css">', '<style>\n' + css + '\n</style>');
rep('<script src="cloud-adapter.js"></script>', '<script>\n' + safe(sdk) + '\n</script>');
rep('<script src="script.js"></script>', '<script>\n' + safe(js) + '\n</script>');

if (/\b(?:src|href)="(?:style\.css|script\.js|cloud-adapter\.js)"/.test(html)) {
  throw new Error('external reference still present');
}

fs.writeFileSync(path.join(out, 'index.html'), html, 'utf8');
console.log('OK inlined bytes=' + Buffer.byteLength(html, 'utf8'));
