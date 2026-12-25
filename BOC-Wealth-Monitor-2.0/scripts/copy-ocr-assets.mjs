/**
 * 将本地 OCR 运行所需资源从 node_modules 复制到 public：
 *  - tesseract.js worker 与 wasm 核心（浏览器端离线运行）
 *  - 中文/英文语言模型（tessdata_fast，体积较小）
 * 仅在升级 tesseract.js 依赖后需要重新执行：npm run ocr:assets
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const src = (...p) => path.join(root, 'node_modules', ...p);
const dest = (...p) => path.join(root, 'public', ...p);

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  const kb = (fs.statSync(to).size / 1024).toFixed(0);
  console.log(`copied ${path.relative(root, to)} (${kb} KB)`);
}

copy(src('tesseract.js/dist/worker.min.js'), dest('tesseract/worker.min.js'));
for (const core of ['tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js']) {
  copy(src('tesseract.js-core', core), dest('tesseract', core));
}
copy(
  src('@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz'),
  dest('tessdata/chi_sim.traineddata.gz'),
);
copy(
  src('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'),
  dest('tessdata/eng.traineddata.gz'),
);
