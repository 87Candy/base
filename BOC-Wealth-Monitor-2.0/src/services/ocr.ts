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

const STATUS_LABELS: Record<string, [string, number, number]> = {
  'loading tesseract core': ['加载 OCR 引擎', 4, 18],
  'initializing tesseract': ['初始化 OCR 引擎', 18, 26],
  'loading language traineddata': ['加载中英文识别模型', 26, 44],
  'initializing api': ['准备识别', 44, 52],
  'recognizing text': ['正在识别截图文字', 52, 100],
};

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
 * 本地 OCR：tesseract.js（WASM）+ 中英文模型，全部资源由本应用自身托管，
 * 图片不会上传到任何服务器，离线也可使用（首次识别后资源会被 Service Worker 缓存）。
 */
export async function recognizeHoldingScreenshot(
  file: Blob,
  onProgress?: (p: OcrProgress) => void,
): Promise<OcrOutcome> {
  onProgress?.({ label: '读取图片', percent: 2 });
  const canvas = await loadImageToCanvas(file);

  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  try {
    worker = await createWorker('chi_sim+eng', 1, {
      workerPath: assetUrl('tesseract/worker.min.js'),
      corePath: assetUrl('tesseract/'),
      langPath: assetUrl('tessdata/'),
      gzip: true,
      logger: (m: { status?: string; progress?: number }) => {
        const meta = m.status ? STATUS_LABELS[m.status] : undefined;
        if (!meta) return;
        const [label, from, to] = meta;
        const ratio = Math.max(0, Math.min(1, m.progress ?? 0));
        onProgress?.({ label, percent: Math.round(from + (to - from) * ratio) });
      },
    });
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '1',
    });
    const { data } = await worker.recognize(canvas);
    onProgress?.({ label: '解析持仓字段', percent: 96 });
    const rawText = data.text || '';
    const fields = parseHoldingText(rawText);
    if (!hasUsefulFields(fields)) {
      throw new Error('未识别到持仓信息，请确认截图包含产品名称、参考市值、持有份额或净值');
    }
    return { fields, rawText, confidence: data.confidence ?? 0 };
  } catch (err) {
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
