import { createWorker, PSM } from 'tesseract.js';
import { hasUsefulFields, parseHoldingText, type OcrParsedFields } from '../lib/ocrParse';

export interface OcrProgress {
  label: string;
  percent: number;
}

export interface OcrOutcome {
  fields: OcrParsedFields;
  rawText: string;
  confidence: number;
}

function assetUrl(path: string): string {
  return new URL(path, document.baseURI).href;
}

/** 与 public/sw.js 的 CACHE_NAME 保持一致：预下载的资源写入该缓存，worker 后续请求可直接命中 */
const OCR_SW_CACHE = 'net-value-watch-v15';
/**
 * 同一份 OCR 资源也随云站点发布（国内访问快）；GitHub Pages 直连较慢时优先从云端下载，
 * 下载完成后仍按同源地址写入缓存，tesseract worker 照常从本应用路径读取。
 */
const CLOUD_ORIGIN = 'https://net-value-watch.app.workbuddy.host';
const CLOUD_SHARECODE = '2UOOY6DF6A';
const IS_CLOUD_HOST =
  typeof location !== 'undefined' && location.hostname === 'net-value-watch.app.workbuddy.host';

/** 建立连接 / 等待响应头的超时（毫秒） */
const CONNECT_TIMEOUT_MS = 25_000;
/** 下载过程中连续无新数据的超时（毫秒）；只要还在持续收到数据就不算超时 */
const IDLE_TIMEOUT_MS = 30_000;
/** 单个文件下载总时长上限（毫秒） */
const TOTAL_TIMEOUT_MS = 10 * 60_000;
/** createWorker 期间无任何进度事件的最长等待时间（毫秒） */
const WORKER_STALL_TIMEOUT_MS = 40_000;

interface OcrAsset {
  path: string;
  label: string;
  /** 有效文件的最小字节数，用来排除 HTML 错误页 */
  minBytes: number;
  contentType: string;
  /** 进度占比权重（按文件体积估算） */
  weight: number;
}

/** 与 wasm-feature-detect 的 simd() 使用完全相同的检测字节，确保与 worker 选中的核心文件一致 */
function supportsWasmSimd(): boolean {
  try {
    return WebAssembly.validate(
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]),
    );
  } catch {
    return false;
  }
}

/** 预加载到本机缓存的全部 OCR 资源（顺序：worker → 引擎核心 → 中英文模型） */
function ocrAssets(): OcrAsset[] {
  const core = supportsWasmSimd()
    ? 'tesseract/tesseract-core-simd-lstm.wasm.js'
    : 'tesseract/tesseract-core-lstm.wasm.js';
  return [
    { path: 'tesseract/worker.min.js', label: '加载 OCR 脚本', minBytes: 50 * 1024, contentType: 'text/javascript', weight: 2 },
    { path: core, label: '下载 OCR 引擎', minBytes: 1024 * 1024, contentType: 'text/javascript', weight: 44 },
    { path: 'tessdata/chi_sim.traineddata.gz', label: '下载中文识别模型', minBytes: 500 * 1024, contentType: 'application/gzip', weight: 20 },
    { path: 'tessdata/eng.traineddata.gz', label: '下载英文识别模型', minBytes: 500 * 1024, contentType: 'application/gzip', weight: 34 },
  ];
}

/** tesseract.js worker 状态 → 界面进度（预加载完成后的 82%–100% 区间） */
const STATUS_LABELS: Record<string, [string, number, number]> = {
  'loading tesseract core': ['加载 OCR 引擎', 82, 86],
  'initializing tesseract': ['初始化 OCR 引擎', 86, 88],
  'loading language traineddata': ['载入中英文识别模型', 88, 92],
  'initializing api': ['准备识别', 92, 95],
  'recognizing text': ['正在识别截图文字', 95, 100],
};

/** 界面需要原样展示的识别失败原因 */
class OcrStageError extends Error {}

/** 服务器返回非 2xx 状态 */
class OcrHttpError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/** 将图片解码到 Canvas：过小放大、过大缩小，统一白底，提升截图识别率 */
async function loadImageToCanvas(file: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片解码失败，请换一张 JPG/PNG 截图'));
      el.src = url;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) throw new Error('图片尺寸异常');

    let scale = 1;
    // 手机截图通常已有足够分辨率，过度放大会让中文/数字出现粘连误识别；
    // 轻度缩到 800px 左右可减少大字号造成的断行/粘连。
    if (w > 800) scale = Math.min(1, 800 / w);
    else if (w < 480) scale = Math.min(2, 900 / w);

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器不支持 Canvas 图像处理');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface DownloadedAsset {
  bytes: Uint8Array;
  contentType: string;
}

/**
 * 带进度和「空闲超时」的下载：只要还在持续收到数据就允许慢慢下完（慢网也能成功），
 * 只有连接超时或长时间收不到新数据才中断，避免把慢速下载误判为失败。
 */
async function fetchAsset(
  url: string,
  opts: {
    credentials: RequestCredentials;
    minBytes: number;
    contentType: string;
    onChunk?: (ratio: number) => void;
  },
): Promise<DownloadedAsset> {
  const controller = new AbortController();
  let stage: 'connect' | 'body' = 'connect';
  let abortReason = '';
  let idleTimer = setTimeout(() => {
    abortReason = '连接超时';
    controller.abort();
  }, CONNECT_TIMEOUT_MS);
  const totalTimer = setTimeout(() => {
    abortReason = '下载超时';
    controller.abort();
  }, TOTAL_TIMEOUT_MS);
  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      abortReason = '下载超时';
      controller.abort();
    }, IDLE_TIMEOUT_MS);
  };
  try {
    const res = await fetch(url, {
      credentials: opts.credentials,
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) throw new OcrHttpError(res.status);
    stage = 'body';
    armIdle();
    const total = Number(res.headers.get('content-length')) || 0;
    let bytes: Uint8Array;
    if (res.body && total > 0) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          armIdle();
          chunks.push(value);
          received += value.length;
          opts.onChunk?.(Math.min(1, received / total));
        }
      }
      bytes = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
    }
    // 校验返回的是真实资源而不是 403/404 的 HTML 页面或空内容
    const head = String.fromCharCode(...bytes.slice(0, 64)).toLowerCase();
    const looksLikeHtml = head.includes('<!doc') || head.includes('<html') || head.includes('<?xml');
    if (looksLikeHtml || bytes.length < opts.minBytes) {
      throw new Error('返回内容不是有效的识别资源');
    }
    opts.onChunk?.(1);
    return { bytes, contentType: opts.contentType };
  } catch (err) {
    if (err instanceof OcrHttpError) throw err;
    if (abortReason) throw new Error(abortReason);
    // fetch 被中断时抛出的是 AbortError，这里优先用我们自己记录的原因
    if (err instanceof Error && err.name === 'AbortError') throw new Error(stage === 'connect' ? '连接超时' : '下载超时');
    throw new Error('网络异常');
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(totalTimer);
  }
}

/** 把下载好的资源按同源地址写入缓存，tesseract worker 之后请求同一路径时可直接命中 */
async function cacheAsset(localUrl: string, asset: DownloadedAsset): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(OCR_SW_CACHE);
    const body = new Blob([asset.bytes as unknown as BlobPart], { type: asset.contentType });
    await cache.put(
      localUrl,
      new Response(body, {
        headers: { 'Content-Type': asset.contentType, 'Content-Length': String(asset.bytes.length) },
      }),
    );
    return true;
  } catch {
    return false;
  }
}

function describeAssetError(err: unknown): string {
  if (err instanceof OcrHttpError) {
    return `服务器返回 ${err.status}${
      err.status === 403 ? '，链接可能已失效，请重新打开带分享码的链接' : ''
    }`;
  }
  return err instanceof Error && err.message ? err.message : '未知原因';
}

/**
 * 预下载单个 OCR 资源：非云站点优先从云站点（国内更快）取，失败再回退到本站地址；
 * 每个来源最多尝试 2 次，全部失败才报错。
 */
async function preloadAsset(asset: OcrAsset, onChunk: (ratio: number) => void): Promise<void> {
  const localUrl = assetUrl(asset.path);
  const sources: { url: string; credentials: RequestCredentials }[] = [];
  if (!IS_CLOUD_HOST) {
    sources.push({
      url: `${CLOUD_ORIGIN}/${asset.path}?sharecode=${CLOUD_SHARECODE}`,
      credentials: 'omit',
    });
  }
  sources.push({ url: localUrl, credentials: 'same-origin' });

  let lastReason = '';
  let downloaded: DownloadedAsset | null = null;
  for (const src of sources) {
    for (let attempt = 1; attempt <= 2 && !downloaded; attempt += 1) {
      try {
        downloaded = await fetchAsset(src.url, {
          credentials: src.credentials,
          minBytes: asset.minBytes,
          contentType: asset.contentType,
          onChunk: (ratio) => onChunk(ratio),
        });
      } catch (err) {
        lastReason = describeAssetError(err);
        // 4xx 说明这个来源本身不可用（如 403/404），直接换下一个来源
        if (err instanceof OcrHttpError && err.status >= 400 && err.status < 500) break;
      }
    }
    if (downloaded) break;
  }
  if (!downloaded) {
    throw new OcrStageError(
      `识别模型下载失败（${lastReason || '未知原因'}）。请检查网络后点「重新识别」`,
    );
  }
  const cached = await cacheAsset(localUrl, downloaded);
  if (!cached && !IS_CLOUD_HOST) {
    throw new OcrStageError(
      '识别资源无法写入本机缓存（可能是浏览器无痕模式或存储空间不足）。请退出无痕模式或清理存储空间后点「重新识别」',
    );
  }
}

/** 预加载全部 OCR 资源：失败/超时时给出明确错误，避免界面无限停在加载中 */
async function preloadOcrAssets(emit: (label: string, percent: number) => void): Promise<void> {
  const start = 2;
  const end = 82;
  const assets = ocrAssets();
  const totalWeight = assets.reduce((sum, a) => sum + a.weight, 0);
  let passed = 0;
  for (const asset of assets) {
    const from = start + Math.round(((end - start) * passed) / totalWeight);
    passed += asset.weight;
    const to = start + Math.round(((end - start) * passed) / totalWeight);
    emit(asset.label, from);
    await preloadAsset(asset, (ratio) => {
      emit(asset.label, Math.round(from + (to - from) * ratio));
    });
  }
}

/**
 * 创建 tesseract worker，并在长时间无进度时主动失败。
 * iOS 主屏幕 PWA 上 tesseract.js 内部的 IndexedDB / fetch 偶发永久挂起且不会 reject，
 * 只能在外层做超时熔断，否则界面会一直停在「加载中英文识别模型」。
 */
async function createWorkerWithWatchdog(
  onLogger: (m: { status?: string; progress?: number }) => void,
): Promise<Awaited<ReturnType<typeof createWorker>>> {
  let lastEventAt = Date.now();
  const workerPromise = createWorker('chi_sim+eng', 1, {
    workerPath: assetUrl('tesseract/worker.min.js'),
    corePath: assetUrl('tesseract/'),
    langPath: assetUrl('tessdata/'),
    gzip: true,
    // 不读写 IndexedDB：iOS PWA 中 tesseract 的 IDB 缓存事务可能永久挂起，导致卡在
    // 「加载中英文识别模型」不动。模型缓存改由 Service Worker 的 Cache Storage 承担。
    cacheMethod: 'none',
    logger: (m: { status?: string; progress?: number }) => {
      lastEventAt = Date.now();
      onLogger(m);
    },
  });

  return new Promise<Awaited<ReturnType<typeof createWorker>>>((resolve, reject) => {
    let settled = false;
    const timer = setInterval(() => {
      if (settled) return;
      if (Date.now() - lastEventAt > WORKER_STALL_TIMEOUT_MS) {
        settled = true;
        clearInterval(timer);
        // 超时后才创建成功的 worker 直接清理掉，避免残留
        void workerPromise.then((w) => w.terminate()).catch(() => undefined);
        reject(
          new OcrStageError(
            '识别引擎加载超时。请保持页面在前台、网络畅通后点「重新识别」；若仍卡住，可完全退出应用再打开重试',
          ),
        );
      }
    }, 1500);
    workerPromise.then(
      (w) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        resolve(w);
      },
      (e) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/**
 * 本地 OCR：tesseract.js（WASM）+ 中英文模型，全部资源由本应用自身托管，
 * 图片不会上传到任何服务器，离线也可使用（首次识别后资源会被 Service Worker 缓存）。
 */
export async function recognizeHoldingScreenshot(
  file: Blob,
  onProgress?: (p: OcrProgress) => void,
): Promise<OcrOutcome> {
  let reported = 1;
  const emit = (label: string, percent: number) => {
    const next = Math.max(reported, Math.min(100, Math.round(percent)));
    reported = next;
    onProgress?.({ label, percent: next });
  };

  emit('读取图片', 1);
  const canvas = await loadImageToCanvas(file);

  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  try {
    await preloadOcrAssets(emit);

    worker = await createWorkerWithWatchdog((m) => {
      const meta = m.status ? STATUS_LABELS[m.status] : undefined;
      if (!meta) return;
      const [label, from, to] = meta;
      const ratio = Math.max(0, Math.min(1, m.progress ?? 0));
      emit(label, from + (to - from) * ratio);
    });

    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '1',
    });
    const { data } = await worker.recognize(canvas);
    emit('解析持仓字段', 96);
    const rawText = data.text || '';
    const fields = parseHoldingText(rawText);
    if (!hasUsefulFields(fields)) {
      throw new OcrStageError('未识别到持仓信息，请确认截图包含产品名称、参考市值、持有份额或净值');
    }
    return { fields, rawText, confidence: data.confidence ?? 0 };
  } catch (err) {
    if (err instanceof OcrStageError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('未识别到') || msg.includes('图片')) throw err;
    throw new Error(`OCR 识别失败：${msg}`);
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // 忽略清理异常
      }
    }
  }
}
