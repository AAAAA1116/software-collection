# screenshot-to-table 试水报告（浏览器端 OCR 识别率实测）

> 性质：**技术试水（spike）**，为需求池候选 `screenshot-to-table`（AI 评分 40）回答唯一问题：**浏览器端 OCR 对真实表格的识别率能不能用**。
> 被测引擎：`tesseract.js@7.0.0`（纯 JS/WASM，候选实现路线），语言包 `@tesseract.js-data` 4.0.0（标准）与 4.0.0_best_int（量化）。
> 测试图：**全部本地生成**（Playwright 1.66 + Edge 渲染 HTML 表格后元素截图），同时导出真值与每格像素坐标，逐格几何比对，**无网图、无人工目测**。
> 工作环境：`%TEMP%\ocr-spike`（仓库外，独立 npm 目录），仓库内除本报告外零改动。
> 一句话结论：**不能用，建议砍掉这条候选**（数据见 §2–§6；复活条件见 §10）。

---

## 0. 判定标准（先立规矩，再看数据）

比对方式：每张测试图的真值 = 生成 HTML 里的原始单元格文本；OCR 词按 bbox 中心点落进真值格；归一化（去空白、全半角标点折叠）后**逐格严格比对**。同时报两个口径：

- **严格口径**：OCR 输出 == 真值。用户拿到什么就是什么。
- **剥离口径**：允许机器先剥掉表格线误检残片（`| ‖ [ ]` 等）再比。这是给 OCR 最有利的算法。

判定线（针对"识别率决定产品生死"的候选，取行业里复制表格场景的通行底线）：

| 判定 | 条件 |
|---|---|
| **能用** | 四类场景全部 ≥95%（严格口径），可直接复制出表 |
| **勉强能用** | ≥3/4 类 ≥85%，且剩余场景 ≥60%，且错误可被置信度机制有效圈出 |
| **不能用** | 任一核心场景 <60%，或存在大量**高置信度静默错误**（错数字但 conf 很高，人工复核 UI 兜不住） |

---

## 1. 结论

**判定：不能用（tesseract.js 路线），建议从需求池砍掉 `screenshot-to-table`。**

关键数字（chi_sim+eng 双包，单张耗时 60–740 ms）：

| 场景 | 严格口径（原始图） | 最佳方案（去网格线+2x 放大，剥离口径） |
|---|---|---|
| 中文课程成绩表（网格线） | **0.0%** | **89.8%** |
| 中英混排论文表（三线表） | 91.7% | 91.7% |
| 纯英文学术表（Times 三线） | 88.1% | 90.5% |
| 低质量 A：10px 小字 + 1x | **4.2%** | **33.3%** |
| 低质量 B：0.7x 缩放 + 1x | **4.8%** | **16.7%** |
| **合计（193 格）** | **37.8%** | **67.4%** |

压死候选的四条证据（详见后文）：

1. **产品主打场景恰好是崩的那类**。目标用户是国内学生贴论文/PPT 截图——小字号、被聊天软件反复压缩、低 DPI 屏摄。这两类实测 17%–33%，离 85% 的及格线差 3–5 倍。干净合成表能到 90%，但真实截图不会那么干净（本测试图还是**无 JPEG 噪声、无倾斜的理想合成图**，实际情况只会更差）。
2. **高置信度静默错数字，人工复核 UI 兜不住**。`43.7→437`、`3.24→324`、`-0.8→-08`（conf 82–90）、`33.9±0.4→33.9+04`（conf 44）——成绩/实验数据里丢小数点是最致命的错，而 tesseract 对它们**报高置信度**（§7：conf<85 阈值只能圈出 83% 的错，误伤 16% 对格；这些静默错大半藏在 conf>85 区）。
3. **tesseract.js v7 的表格结构输出是废的**：`data.tables` 在全部 10 张图（5 场景 × 2 预处理）上**恒为空**，行列还原必须自研（词坐标聚行可行，干净图串行率≈0，低质图整行丢失，§6）。
4. **首屏 ≤300KB 红线守不住**：最省配置（LSTM 精简 wasm 1.04MB + chi_sim 量化包 1.64MB，gzip）≈ **2.7 MB**；中英双语量化包 ≈ **5.5 MB**；标准包组合 ≈ 31 MB（§8）。这不是调参能解决的，是 WASM OCR 的固定底盘。

---

## 2. 测试集怎么造的（可复跑）

环境准备（全部在仓库外）：

```powershell
# 清掉失效代理（本机 127.0.0.1:7897 无人监听）
$env:HTTP_PROXY=$null; $env:HTTPS_PROXY=$null; $env:ALL_PROXY=$null
$env:http_proxy=$null; $env:https_proxy=$null; $env:all_proxy=$null
mkdir $env:TEMP\ocr-spike; cd $env:TEMP\ocr-spike
npm init -y
'registry=https://registry.npmmirror.com' | Out-File -Encoding ascii .npmrc
npm install tesseract.js          # 13 packages, 6s
# Playwright 直接借用仓库里现成的（不新装，不在仓库里 install）
```

`gen.mjs`：渲染 5 张表（4 类场景 + 低质量拆成两档），元素截图 + 导出每格 bbox 真值。

```js
// gen.mjs — Playwright(仓库里的 playwright@1.66, Edge channel) 渲染 HTML 表格 → 截图 + 真值
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/Administrator/Desktop/software_collection/node_modules/playwright');

const SCEN = [];
function tableHtml(rows, cls) {
  const head = rows[0].map((c, i) => `<th data-c="0-${i}">${c}</th>`).join('');
  const body = rows.slice(1).map((r, ri) =>
    `<tr>${r.map((c, ci) => `<td data-c="${ri + 1}-${ci}">${c}</td>`).join('')}</tr>`).join('\n');
  return `<table id="t" class="${cls}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

// ---- 场景 1: 中文成绩单（全网格线, 14px YaHei, deviceScaleFactor=2）----
SCEN.push({ id: 'cn-grades', desc: '中文课程成绩表(14px, 2x)', dsf: 2, zoom: 1,
  rows: [
    ['学号', '姓名', '课程名称', '期中成绩', '期末成绩', '总评成绩', '绩点'],
    ['20230101', '张三', '高等数学(上)', '78', '85', '82.5', '3.4'],
    ['20230102', '李四', '线性代数', '91', '88', '89.5', '4.0'],
    ['20230103', '王五', '大学英语', '83', '76', '79.5', '3.0'],
    ['20230104', '赵六', '数据结构', '65', '71', '68.0', '2.1'],
    ['20230105', '孙七', '概率论与数理统计', '88', '92', '90.4', '4.2'],
    ['20230106', '周八', '思想政治理论', '79', '81', '80.2', '3.1'],
  ],
  css: `table{border-collapse:collapse;font:14px "Microsoft YaHei",sans-serif}
        th,td{border:1px solid #666;padding:6px 10px;text-align:center}
        th{background:#e8e8e8;font-weight:bold}` });

// ---- 场景 2: 中英混排论文实验表（三线表, 13px, 含参数量/百分号/全角括号/±类符号）----
SCEN.push({ id: 'cn-en-mix', desc: '中英混排实验结果表(13px, 2x, 三线表)', dsf: 2, zoom: 1,
  rows: [
    ['方法', '参数量(M)', '准确率(%)', '召回率(%)', 'F1值', '提升幅度'],
    ['Baseline(BERT)', '109.5', '82.3', '79.8', '0.810', '—'],
    ['Ours+CLM', '109.5', '87.6', '85.2', '0.864', '+4.3'],
    ['RoBERTa', '124.6', '85.1', '82.9', '0.840', '+2.8'],
    ['ALBERT-xxl', '223.4', '86.9', '84.0', '0.854', '+4.0'],
    ['T5-large', '737.5', '88.2', '86.7', '0.874', '+5.9'],
  ],
  css: `table{border-collapse:collapse;font:13px "Microsoft YaHei",sans-serif}
        td,th{padding:5px 12px;text-align:center;border:none}
        table{border-top:1.6px solid #000;border-bottom:1.6px solid #000}
        thead tr{border-bottom:0.8px solid #000}
        th{font-weight:bold}` });

// ---- 场景 3: 纯英文学术表（Times New Roman 12px, 三线, 含 ±标准差）----
SCEN.push({ id: 'en-academic', desc: '纯英文学术论文表(12px Times, 2x, 三线表)', dsf: 2, zoom: 1,
  rows: [
    ['Method', 'Params', 'BLEU', 'ROUGE-1', 'ROUGE-L', 'METEOR', 'Latency(ms)'],
    ['NMT-Base', '61.3M', '28.4', '43.1', '40.2', '22.7', '34'],
    ['Transformer-Big', '213M', '31.7', '45.8', '42.9', '24.9', '58'],
    ['Ours (K=8)', '74.2M', '33.9±0.4', '47.2', '44.6±0.3', '26.3', '41'],
    ['Ours (K=16)', '98.7M', '34.6±0.3', '47.9', '45.1±0.2', '26.8', '49'],
    ['Fine-tuned GPT', '1750M', '32.1', '46.5', '43.8', '25.4', '112'],
  ],
  css: `table{border-collapse:collapse;font:12px "Times New Roman",serif}
        td,th{padding:4px 10px;text-align:right;border:none}
        td:first-child,th:first-child{text-align:left}
        table{border-top:1.5px solid #000;border-bottom:1.5px solid #000}
        thead tr{border-bottom:0.75px solid #000}
        th{font-weight:bold}` });

// ---- 场景 4a: 低质量·小字号（10px, deviceScaleFactor=1 → 字高≈13 图像像素）----
SCEN.push({ id: 'low-small', desc: '低质量:10px小字号+1x(系统监控表)', dsf: 1, zoom: 1,
  rows: [
    ['指标', '数值', '单位', '同比'],
    ['CPU使用率', '43.7', '%', '+2.1'],
    ['内存占用', '3.24', 'GB', '-0.8'],
    ['磁盘IO', '128', 'MB/s', '+12'],
    ['网络延迟', '36', 'ms', '-5'],
    ['GPU温度', '71', '摄氏度', '+3'],
  ],
  css: `table{border-collapse:collapse;font:10px "Microsoft YaHei",sans-serif}
        th,td{border:1px solid #999;padding:3px 8px;text-align:center}
        th{background:#f0f0f0}` });

// ---- 场景 4b: 低质量·缩放（英文学术表内容, CSS zoom 0.7, dsf=1 → 模拟低DPI屏摄/缩略图）----
SCEN.push({ id: 'low-zoom', desc: '低质量:英文表缩放0.7x+1x(低DPI屏摄感)', dsf: 1, zoom: 0.7,
  rows: SCEN[2].rows, css: SCEN[2].css });

const gt = {};
const browser = await chromium.launch({ channel: 'msedge' });
for (const s of SCEN) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: s.dsf });
  const page = await ctx.newPage();
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#fff} #wrap{padding:24px;zoom:${s.zoom}} ${s.css}</style>
    <div id="wrap">${tableHtml(s.rows, s.id)}</div>`);
  await page.waitForTimeout(150);
  const geo = await page.evaluate(() => {
    const t = document.querySelector('#t').getBoundingClientRect();
    const cells = [...document.querySelectorAll('#t [data-c]')].map(e => {
      const r = e.getBoundingClientRect();
      return { id: e.dataset.c, text: e.innerText, x: r.x, y: r.y, w: r.width, h: r.height };
    });
    return { table: { x: t.x, y: t.y, w: t.width, h: t.height }, cells };
  });
  fs.mkdirSync('images', { recursive: true });
  await (await page.$('#t')).screenshot({ path: `images/${s.id}.png` });
  gt[s.id] = {
    desc: s.desc, image: `images/${s.id}.png`, dsf: s.dsf,
    nRows: s.rows.length, nCols: s.rows[0].length,
    cells: geo.cells.map(c => ({
      id: c.id, row: +c.id.split('-')[0], col: +c.id.split('-')[1], text: c.text,
      box: [(c.x - geo.table.x) * s.dsf, (c.y - geo.table.y) * s.dsf, c.w * s.dsf, c.h * s.dsf],
    })),
  };
  await ctx.close();
}
await browser.close();
fs.writeFileSync('gt.json', JSON.stringify(gt, null, 1));
```

成图尺寸：`cn-grades 1100×450`、`cn-en-mix 1012×330`、`en-academic 1060×282`、`low-small 191×127`、`low-zoom 372×92`。已用肉眼看图核对渲染无误。

## 3. 识别脚本（可复跑）

`ocr.mjs` 核心（逐格几何比对 + 编辑距离；PSM 6/11/4 各跑一遍，结果三者**完全一致**，下表取 psm6）：

```js
// 词 → 格子：按词 bbox 中心点落进真值单元格框（±2px 容差）
// 归一化后严格比对；charAcc = 1 - 编辑距离/字符数（逐格平均）
const { data } = await worker.recognize(img, { psm }, { blocks: true, text: true }); // ★blocks 必须显式传
```

⚠️ 复跑必知的三个坑（本试水都踩过）：
1. **tesseract.js v7 默认不返回 `data.blocks`**，必须 `recognize(img, opts, {blocks:true})`，否则坐标全丢、比对恒为 0%。
2. `data.tables` 传 `{tables:true}` 也**恒为空数组**（10/10 张图，见 §6）。
3. 语言包 `cachePath` 默认行为不可靠（跑完找不到落盘文件），用 `langPath: 'tessdata'` 指到本地目录最稳。

## 4. 逐图准确率总表

chi_sim+eng 标准包；`严格` = 逐格严格比对；`剥离` = 剥掉表格线残片后再比；字符准确率 = 1−编辑距离/格。

### 4.1 原始图（产品不做任何预处理的默认表现）

| 图 | 格数 | 严格 cellAcc | 字符准确率 | 词数 | 丢格(空) | 平均词 conf | 耗时 |
|---|---|---|---|---|---|---|---|
| cn-grades | 49 | **0.0%** | 4.8% | 84 | 2 | 44.7 | 724 ms |
| cn-en-mix | 36 | **91.7%** | 95.1% | 49 | 0 | 89.7 | 228 ms |
| en-academic | 42 | **88.1%** | 98.3% | 45 | 0 | 86.9 | 278 ms |
| low-small | 24 | **4.2%** | 8.1% | 25 | 6 | 48.2 | 227 ms |
| low-zoom | 42 | **4.8%** | 12.4% | 8 | 35 | 46.8 | 61 ms |
| 合计 | 193 | **37.8%** | — | — | 43 | — | — |

（口径注：37.8% 为 `ocr.mjs` 归一化结果；`recount.mjs` 的归一化多剥一层边框残片字符，个别场景差 1–2 格（low-small 4.2%→8.3%），合计 38.3%，不影响判定。）

典型输出（cn-grades 全表实际识别文本，自行体会）：

```
| FS mE WEeW | Was | BRAS SES | 68
Coron [=| meme | nm | 5 | ws | as
Coon [sm] msn | a | wm | ms | a0)
```

网格线表格上 LSTM 把竖线/外框当字符笔画、整格汉字糊成 `meme`/`wm`，**数字列也无法幸免**（`82.5→ws`）。

### 4.2 预处理消融：去网格线（canvas 长暗线检测→涂白）

| 图 | 剥离口径 cellAcc | 相对原始 | 说明 |
|---|---|---|---|
| cn-grades | 79.6%（严格口径仍 4.1%，残片污染） | 0%→80% | 去线是网格线表格的**生死开关** |
| cn-en-mix | 88.9% | ≈持平 | 三线表本来就干净 |
| en-academic | 90.5% | +2.4pp | |
| low-small | 4.2% | ≈持平 | 去线救不了小字 |
| low-zoom | 0.0% | −4.8pp | 去线把糊成一团的字整行抹掉了 |

### 4.3 预处理消融：去网格线 + 2x Lanczos 放大（本试水给 OCR 的最优条件）

| 图 | 格数 | 严格 cellAcc | **剥离口径 cellAcc** | 字符准确率 | 耗时 |
|---|---|---|---|---|---|
| cn-grades | 49 | 16.3% | **89.8%** | 67.2%（错格多为 `|` 残片污染） | 704 ms |
| cn-en-mix | 36 | 83.3% | **91.7%** | 93.5% | 368 ms |
| en-academic | 42 | 90.5% | **90.5%** | 98.7% | 435 ms |
| low-small | 24 | 4.2% | **33.3%** | 33.1% | 253 ms |
| low-zoom | 42 | 16.7% | **16.7%** | 64.5% | 326 ms |
| 合计 | 193 | 43.0% | **67.4%** | — | — |

放大 2x 后 cn-grades 的错格只剩 5 个（`期末成绩→期未成绩`、`85→8s`、`82.5→825`、`3.4→34`），**但全是 conf 56–66 的静默数字错**。low-zoom 放大后仍 17%——0.7x 缩放造成的细节丢失不可逆。

### 4.4 语言包消融

| 配置 | cn-grades | cn-en-mix | en-academic | low-small | 结论 |
|---|---|---|---|---|---|
| chi_sim+eng 标准包 | 0% | 91.7% | 88.1% | 4.2% | 基准 |
| chi_sim+eng **best_int 量化包** | 0% | 91.7% | 88.1% | 4.2% | **15 组跑分与标准包完全一致，量化无明显精度代价** |
| 仅 eng 包 | 0% | 80.6%（中文格 **0%**，全为乱码） | 85.7% | 0% | 中文必须带 chi_sim，无商量 |

### 4.5 PSM 消融

PSM 6（整块）/ 4（单列）/ 11（稀疏文本）在全部图、全部配置上结果**逐格一致**。没有调 PSM 能翻盘的空间。

## 5. 中文 vs 英文差距

最佳方案（去线+2x，剥离口径）下：

| 图 | 含中文格 acc（n） | 纯英文/数字格 acc（n） |
|---|---|---|
| cn-grades | 89%（19） | 90%（30） |
| cn-en-mix | 83%（6，样本小） | 93%（30） |
| low-small | **20%（10）** | 43%（14） |

- **清晰 + 够大字号时，中英差距不大**（89% vs 90%）——tesseract 中文的口碑差主要是低分辨率。
- **一旦字号小，中文先死**：low-small 中文格 20% vs 英文 43%。中文笔画密度高，10px 字号的截图直接超出 LSTM 分辨率下限。而学生截图里的论文表格中文恰恰多为小字。
- 仅 eng 包时中文格 0%（输出 `Bi&`、`SHEM)` 这类乱码），chi_sim 不可替代。

## 6. 表格结构还原

- **tesseract.js v7 的表格通道不可用**：`{tables:true}` 时 `data.tables` 在 **10/10 张图全部为空**（含网格线清晰的 cn-grades）。产品必须自研行列还原。
- 自研路径实测可行（词 bbox 按 y 中心聚类成行，再按真值列序对齐）：

| 输入 | 行数还原 | 串行（一行混两行词） | 漏行 |
|---|---|---|---|
| 原始·干净表（cn-en-mix/en-academic） | 6/6、6/6 | 0 行 | 0 |
| 原始·网格线表（cn-grades） | **4/7** | 4 行全串行 | 3 行 |
| 去线+2x | 7/7 | 0 行 | 0 |
| 低质量（low-zoom 原始） | **1/6** | 0 | 5 行（数据区整行丢失） |

- 结论：结构层本身不难补（列边界还得靠自研投影），但它依赖文字层先认对；低质量图上结构是**整块塌掉**而不是局部出错。

## 7. 置信度机制能不能兜底（决定"人工修正 UI"这条活路）

对最佳方案的 193 格，按词 conf 设阈值标"需复核"：

| 阈值 | 圈出的错格 | 误伤对格 | 未标记区残留错误 |
|---|---|---|---|
| <70 | 63% | 3% | 23 格 |
| <80 | 75% | 8% | 16 格 |
| <85 | 83% | 16% | 11 格 |
| <90 | 92% | **28%** | 5 格 |

要把错误圈到 90%+，得让人复核近 1/3 的格子——"OCR 帮你省时间"的产品价值直接归零；不复核又会吃到 §1-2 那类 conf>85 的丢小数点静默错（`43.7→437` conf 89、`3.24→324` conf 90）。**对"成绩/实验数据"这种用户最怕错的场景，置信度通道不够可信。**

## 8. 体积与首屏（300KB 红线）

| 资产 | raw | gzip |
|---|---|---|
| `tesseract.esm.min.js` | 62 KB | 10 KB |
| `worker.min.js` | 109 KB | 33 KB |
| `tesseract-core-simd-lstm.wasm`（LSTM 精简核心） | 2.79 MB | **1.04 MB** |
| `chi_sim.traineddata`（标准 4.0.0） | 42.3 MB | **19.2 MB** |
| `chi_sim.traineddata`（best_int 量化） | 2.36 MB | **1.64 MB** |
| `eng.traineddata`（best_int 量化） | 4.95 MB | **2.82 MB** |
| 中英双语最小首跑载荷 | — | **≈ 5.5 MB**（gzip；只挂中文 ≈ 2.7 MB） |

- **首屏 ≤300KB 红线必破**，且破在 wasm 核心（1.04MB）+ 语言包（1.6MB+）上，与工具自身代码无关。
- 语言包**好消息**：best_int 量化包与标准包 15 组跑分完全一致（§4.4），体积 19.2MB→1.64MB，可行。
- **加载耗时**（本机 Node 环境实测）：worker+双标准包本地加载 248–425 ms；纯 eng 包 141 ms。首次需联网下载时：本机到 jsdelivr 实测约 0.1–0.5 MB/s，chi_sim 标准包 **263 秒**、best_int 包 **22 秒**——国内直连 jsdelivr 还时常不通，**语言包必须自托管**（量化包 ~4.5MB 双语，作为"首次粘贴图后"的懒加载尚可接受，作为首屏绝对不行）。
- 识别本身速度可接受：单张 60–740 ms（表越大越慢），用户无感等待内。

## 9. 本次试水的边界（如实声明）

1. **没有测其他引擎**（PaddleOCR.onnx / Chrome 内置 Document API / 服务端 OCR）。结论只对"浏览器端 tesseract.js"这条候选路线成立。
2. 测试图是**理想合成图**（白底、无噪声、无 JPEG 压缩、无倾斜）。真实微信截图/屏摄只会更差——尤其 low-small/low-zoom 两类的崩溃大概率被**低估而非高估**。
3. 每场景 1 张图、24–49 格，样本量是试水级的；但场景间 0%→90% 的落差远大于样本噪声，判定方向不会翻。
4. 本试水只在 Node 环境跑 tesseract.js；浏览器端 Worker 行为（CSP、SharedArrayBuffer）未验证。
5. 全部产物在 `%TEMP%\ocr-spike`（`gen.mjs / ocr.mjs / pp.mjs / recount.mjs / final.mjs / rowcluster.mjs / conf.mjs / gt*.json / results-*.json / struct.json / langpack*.json / images*/`），**未提交进仓库**；仓库内新增文件仅本报告。

## 10. 如果仍要做这类工具（路线与风险，供复活评审用）

**要推翻本判定，必须同时做到以下三点，缺一即回到"不能用"：**

1. **换识别引擎**：tesseract 的 LSTM 对小字号中文是能力级短板，不是调参问题。候选路线是 PaddleOCR（PP-OCRv4/v5）转 ONNX 跑 onnxruntime-web——中文小字识别显著更强，但 wasm+模型体积更大（≥ 8MB 级），300KB 红线破得更彻底，只能走"首次使用时懒加载 + 明确进度条"。
2. **结构还原必须自研**：tesseract 的表格输出不可用（§6）；行聚类 + 列投影 + 网格线检测（canvas，本试水 `pp.mjs` 的去线算法可直接复用）一套都不能少，这是本候选被严重低估的工作量——OCR 只是管道的一段。
3. **修正 UI 不能只靠置信度**：§7 表明高置信度静默错会漏网。兜底要做"数字格式校验"（如 `437` 对 `43.7` 的整数化告警、±标准差模式、全表列类型一致性检查），把语义规则叠在 conf 之上；且默认全表可编辑、逐格 diff 高亮。**用户是拿成绩表/实验数据来的，错一个数字的代价等于整个工具作废。**

**风险评估**：即使三点全做，小字号场景（论文截图常态）的识别率上限仍未被本试水证明可行；而需求池里该候选的全部产品价值押在识别率上，识别率不达标时修正 UI 只是把成本转嫁给用户。**以 40 分的候选评分，不值得为此支付"换引擎 + 自研结构 + 语义校验"三件重作的试错成本。**

## 11. 建议

- **砍掉 `screenshot-to-table` 当前形态**（浏览器端 tesseract.js 路线），在 BACKLOG 评审记录本次判定与本报告。
- 若未来评审通过"换 PaddleOCR/服务端 OCR 再试水"，先复跑本测试集（`gen.mjs` + `ocr.mjs` 直接可用），**及格线沿用 §0**：四类场景剥离口径 ≥85%、丢小数点类静默错为 0，才进入开发。
- 顺手可回收的资产：`pp.mjs` 的去网格线算法、逐格几何比对评分脚本，对任何 OCR 类候选都可复用。

---

### 附：复跑清单

```powershell
cd $env:TEMP\ocr-spike
node gen.mjs                                   # 出 5 张图 + gt.json
node ocr.mjs chi_sim,eng gt.json               # 原始图 × 3 PSM
node pp.mjs                                    # canvas 去线(+2x) → gt-pp.json / gt-pp2x.json
node ocr.mjs chi_sim,eng gt-pp2x.json          # 最佳方案
node ocr.mjs eng gt.json                        # 仅英文对照
$env:LANG_PATH='tessdata-best'; node ocr.mjs chi_sim,eng gt.json   # best_int 量化包对照
node recount.mjs results-*.json                # 剥离口径/错误类型重算
node rowcluster.mjs                            # 结构还原
node struct.mjs                                # data.tables 通道验证（恒空）
node conf.mjs results-chi_sim_eng-gt-pp2x.json # 置信度阈值扫描
```
