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

/** 单个模型文件下载超时（毫秒） */
const MODEL_FETCH_TIMEOUT_MS = 40_000;
/** createWorker 期间无任何进度事件的最长等待时间（毫秒） */
const WORKER_STALL_TIMEOUT_MS = 40_000;

/** 预加载到本机缓存的中英文识别模型（路径与 tesseract.js 内部请求保持一致） */
const OCR_MODEL_FILES: { lang: 'chi_sim' | 'eng'; label: string }[] = [
  { lang: 'chi_sim', label: '下载中文识别模型' },
  { lang: 'eng', label: '下载英文识别模型' },
];

/** tesseract.js worker 状态 → 界面进度（100 分制区间） */
const STATUS_LABELS: Record<string, [string, number, number]> = {
  'loading tesseract core': ['加载 OCR 引擎', 16, 26],
  'initializing tesseract': ['初始化 OCR 引擎', 26, 30],
  'loading language traineddata': ['载入中英文识别模型', 30, 46],
  'initializing api': ['准备识别', 46, 52],
  'recognizing text': ['正在识别截图文字', 52, 100],
};

/** 界面需要原样展示的识别失败原因 */
class OcrStageError extends Error {}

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

/**
 * 在页面上下文里下载一个模型文件：带超时、流式进度、gzip 魔数校验与一次重试。
 * 下载成功的响应会被 Service Worker 缓存，随后 tesseract worker 内部请求同一 URL 时可直接命中。
 */
async function downloadModel(url: string, onChunk: (ratio: number) => void): Promise<number> {
  let lastReason = '';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODEL_FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { credentials: 'same-origin', signal: controller.signal });
      if (!res.ok) {
        lastReason = `服务器返回 ${res.status}${
          res.status === 403 ? '，链接可能已失效，请重新打开带分享码的链接' : ''
        }`;
        continue;
      }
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
            chunks.push(value);
            received += value.length;
            onChunk(Math.min(1, received / total));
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
      // 校验返回的是模型数据而不是 403/404 页面：
      // 有的静态服务器会直接返回 gzip 原始字节，有的会带 Content-Encoding: gzip 由浏览器自动解压，
      // 两种情况都是合法模型，只需排除 HTML 错误页和过小的内容。
      const head = String.fromCharCode(...bytes.slice(0, 16)).toLowerCase();
      const looksLikeHtml = head.includes('<!doc') || head.includes('<html') || head.includes('<?xml');
      if (looksLikeHtml || bytes.length < 200 * 1024) {
        lastReason = '返回内容不是有效的模型文件';
        continue;
      }
      onChunk(1);
      return bytes.length;
    } catch (err) {
      lastReason = err instanceof Error && err.name === 'AbortError' ? '下载超时' : '网络异常';
    } finally {
      clearTimeout(timer);
    }
  }
  throw new OcrStageError(
    `识别模型下载失败（${lastReason || '未知原因'}）。请检查网络后点「重新识别」`,
  );
}

/** 预加载全部中英文识别模型：失败/超时时给出明确错误，避免界面无限停在加载中 */
async function preloadOcrModels(emit: (label: string, percent: number) => void): Promise<void> {
  const start = 2;
  const end = 16;
  const total = OCR_MODEL_FILES.length;
  for (let i = 0; i < total; i += 1) {
    const file = OCR_MODEL_FILES[i];
    const from = start + Math.round(((end - start) * i) / total);
    const to = start + Math.round(((end - start) * (i + 1)) / total);
    const url = assetUrl(`tessdata/${file.lang}.traineddata.gz`);
    emit(file.label, from);
    await downloadModel(url, (ratio) => {
      emit(file.label, Math.round(from + (to - from) * ratio));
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
    await preloadOcrModels(emit);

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
