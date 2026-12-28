import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, FileText, ImagePlus, Loader2, RefreshCw } from 'lucide-react';
import { Sheet } from '../components/Sheet';
import { recognizeHoldingScreenshot, type OcrProgress } from '../services/ocr';
import { hasUsefulFields, type OcrParsedFields } from '../lib/ocrParse';
import { fmtMoney, fmtNav, shortDate } from '../lib/format';
import { shortOfficialName } from '../lib/productDisplay';
import { lookupOfficialProduct } from '../services/navBackend';
import type { HoldingPrefill } from './AddHoldingSheet';

type Phase = 'idle' | 'running' | 'done' | 'error';

const Row = ({ label, value, accent }: { label: string; value: string; accent?: boolean }) => (
  <div className="flex items-start justify-between gap-3 px-3 py-2">
    <span className="shrink-0 text-[12px] text-muted">{label}</span>
    <span
      className={`min-w-0 break-all text-right text-[12px] font-medium tabular-nums ${
        accent ? 'text-brand' : 'text-ink'
      }`}
    >
      {value}
    </span>
  </div>
);

export function OcrImportSheet({
  open,
  onClose,
  onUse,
}: {
  open: boolean;
  onClose: () => void;
  onUse: (prefill: HoldingPrefill) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const runIdRef = useRef(0);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<OcrProgress>({ label: '', percent: 0 });
  const [fields, setFields] = useState<OcrParsedFields | null>(null);
  const [rawText, setRawText] = useState('');
  const [confidence, setConfidence] = useState(0);
  const [error, setError] = useState('');
  const [showRaw, setShowRaw] = useState(false);

  useEffect(() => {
    if (!open) {
      runIdRef.current += 1;
      setFile(null);
      setPhase('idle');
      setProgress({ label: '', percent: 0 });
      setFields(null);
      setRawText('');
      setConfidence(0);
      setError('');
      setShowRaw(false);
    }
  }, [open]);

  useEffect(() => {
    if (!file) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const runRecognize = async (target: File) => {
    const runId = (runIdRef.current += 1);
    setPhase('running');
    setError('');
    setFields(null);
    setRawText('');
    setShowRaw(false);
    setProgress({ label: '准备识别', percent: 1 });
    try {
      const outcome = await recognizeHoldingScreenshot(target, (p) => {
        if (runIdRef.current === runId) setProgress(p);
      });
      if (runIdRef.current !== runId) return;
      setFields(outcome.fields);
      setRawText(outcome.rawText);
      setConfidence(outcome.confidence);
      setPhase('done');
    } catch (err) {
      if (runIdRef.current !== runId) return;
      setError(err instanceof Error ? err.message : 'OCR 识别失败，请重试');
      setPhase('error');
    }
  };

  // 识别出产品代码后，用官网净值列表里的官方名称覆盖 OCR 名称（如 招睿金易 → 招睿金鼎），并补全最新净值
  const recognizedCode = fields?.code;
  useEffect(() => {
    if (phase !== 'done' || !recognizedCode) return;
    const runId = runIdRef.current;
    let cancelled = false;
    void lookupOfficialProduct(recognizedCode).then((official) => {
      if (cancelled || runIdRef.current !== runId || !official) return;
      const shortName = shortOfficialName(official.name);
      if (!shortName) return;
      setFields((prev) => {
        if (!prev || prev.code !== recognizedCode) return prev;
        const nameChanged = (prev.name ?? '').trim() !== shortName;
        return {
          ...prev,
          name: shortName,
          nameCorrectedByCode: nameChanged || prev.nameCorrectedByCode,
          navLatest: prev.navLatest ?? official.nav ?? undefined,
          navDate: prev.navDate ?? official.navDate ?? undefined,
          tenThousandYield: prev.tenThousandYield ?? official.wan ?? undefined,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [phase, recognizedCode]);

  const handleFile = (f: File | null | undefined) => {
    if (!f) return;
    if (!f.type.startsWith('image/')) {
      setError('请选择图片文件（JPG / PNG 截图）');
      setPhase('error');
      return;
    }
    if (f.size > 20 * 1024 * 1024) {
      setError('图片超过 20MB，请压缩后再试');
      setPhase('error');
      return;
    }
    setFile(f);
    void runRecognize(f);
  };

  const buildPrefill = (): HoldingPrefill => ({
    name: fields?.name,
    code: fields?.code,
    channel: fields?.channel,
    shares: fields?.shares,
    currentValue: fields?.currentValue,
    costAmount: fields?.costAmount,
    buyNav: fields?.buyNav,
    buyDate: fields?.buyDate,
    buyDateEstimated: fields?.buyDateEstimated,
    buyNavEstimated: fields?.buyNavEstimated,
    navLatest: fields?.navLatest,
    navDate: fields?.navDate,
    yield7d: fields?.yield7d ?? null,
    yield14d: fields?.yield14d ?? null,
    tenThousandYield: fields?.tenThousandYield ?? null,
    status: fields?.status,
    maturityDate: fields?.maturityDate,
    profit: fields?.profit,
    profitRate: fields?.profitRate,
    ocr: true,
  });

  const ready = phase === 'done' && fields !== null && hasUsefulFields(fields);

  return (
    <Sheet open={open} title="截图导入持仓" onClose={onClose}>
      <input
        ref={inputRef}
        id="ocr-file-input"
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          handleFile(f);
        }}
      />

      <div className="space-y-3">
        <div className="rounded-[8px] bg-[#FFF6EE] px-3 py-2 text-[11px] leading-[17px] text-[#C96A20]">
          选择银行 App 的「持仓详情」截图，本机离线 OCR 识别产品名称、市值、份额、净值并预填表单；
          识别结果需你确认后才会保存到本机，图片不会上传。
        </div>

        {!file && (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-[12px] border border-dashed border-[#F3C7A8] bg-[#FFFBF8] px-4 py-7 active:bg-[#FFF3E9]"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#FFF1E6] text-brand">
              <ImagePlus className="h-6 w-6" />
            </span>
            <span className="text-[14px] font-medium text-ink">选择持仓截图</span>
            <span className="text-[11px] text-muted">从相册选择，或直接拍照 / 选取文件</span>
          </button>
        )}

        {file && (
          <div className="flex gap-3 rounded-[12px] border border-[#F0F1F4] bg-[#FAFBFC] p-2.5">
            <div className="h-[92px] w-[54px] shrink-0 overflow-hidden rounded-[6px] bg-white shadow-sm">
              {preview && <img src={preview} alt="持仓截图预览" className="h-full w-full object-contain" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] font-medium text-ink">{file.name || '持仓截图'}</div>
              <div className="mt-0.5 text-[11px] text-muted">
                {phase === 'running' && `正在识别… ${progress.percent}%`}
                {phase === 'done' && `识别完成 · 置信度 ${Math.round(confidence)}%`}
                {phase === 'error' && '识别未完成'}
                {phase === 'idle' && '等待识别'}
              </div>
              {phase === 'running' && (
                <div className="mt-2">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#EDEFF2]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#FF9A42] to-[#FF5D1C] transition-all"
                      style={{ width: `${Math.max(4, progress.percent)}%` }}
                    />
                  </div>
                  <div className="mt-1 text-[11px] text-muted">{progress.label}</div>
                </div>
              )}
              {phase !== 'running' && (
                <div className="mt-2 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    className="text-[11px] font-medium text-brand"
                  >
                    更换截图
                  </button>
                  {file && phase !== 'idle' && (
                    <button
                      type="button"
                      onClick={() => void runRecognize(file)}
                      className="inline-flex items-center gap-1 text-[11px] text-muted"
                    >
                      <RefreshCw className="h-3 w-3" />
                      重新识别
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {phase === 'error' && (
          <div className="flex items-start gap-2 rounded-[8px] bg-[#FDECEC] px-3 py-2 text-[11px] leading-[17px] text-[#C0392B]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error || '识别失败，请换一张清晰截图重试'}</span>
          </div>
        )}

        {phase === 'done' && fields && (
          <>
            <div className="overflow-hidden rounded-[10px] border border-[#F0F1F4]">
              <div className="flex items-center gap-1.5 bg-[#F7F8FA] px-3 py-2 text-[12px] font-medium text-ink">
                <CheckCircle2 className="h-3.5 w-3.5 text-down" />
                识别结果（请核对，下一步可修改）
              </div>
              <div className="divide-y divide-[#F4F5F7]">
                <Row label="产品名称" value={fields.name ?? '未识别，可在下一步填写'} />
                {fields.nameCorrectedByCode ? (
                  <Row
                    label="名称校正"
                    value={`已按产品代码 ${fields.code ?? ''} 匹配官网名称`}
                    accent
                  />
                ) : (
                  fields.autoCorrected && (
                    <Row label="错字纠正" value="已自动纠正常见形近字（如 招害 → 招睿）" />
                  )
                )}
                <Row label="产品代码" value={fields.code ?? '未识别'} />
                {fields.channel && <Row label="渠道" value={fields.channel} />}
                <Row
                  label="参考市值"
                  value={fields.currentValue !== undefined ? `¥ ${fmtMoney(fields.currentValue)}` : '未识别'}
                  accent
                />
                <Row
                  label="持有份额"
                  value={
                    fields.shares !== undefined
                      ? fields.shares.toLocaleString('zh-CN', { maximumFractionDigits: 4 })
                      : '未识别'
                  }
                />
                <Row
                  label="最新净值"
                  value={
                    fields.navLatest !== undefined
                      ? `${fmtNav(fields.navLatest)}${fields.navDate ? `（${shortDate(fields.navDate)}）` : ''}`
                      : '未识别'
                  }
                />
                {fields.buyNav !== undefined && (
                  <Row
                    label={fields.buyNavEstimated ? '买入净值（未识别收益，暂按最新净值）' : '买入净值（推算）'}
                    value={fmtNav(fields.buyNav)}
                  />
                )}
                {fields.buyDate && (
                  <Row
                    label="买入日期"
                    value={fields.buyDateEstimated ? `${fields.buyDate}（未识别到，默认今天）` : fields.buyDate}
                  />
                )}
                {fields.maturityDate && (
                  <Row label="最早可赎回日" value={fields.maturityDate} accent />
                )}
                {(fields.yield7d !== undefined ||
                  fields.yield14d !== undefined ||
                  fields.tenThousandYield !== undefined) && (
                  <Row
                    label="收益率"
                    value={[
                      fields.yield7d !== undefined ? `7日 ${fields.yield7d}%` : null,
                      fields.yield14d !== undefined ? `14日 ${fields.yield14d}%` : null,
                      fields.tenThousandYield !== undefined ? `万收 ${fields.tenThousandYield}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  />
                )}
                <Row
                  label="收益率识别情况"
                  value={
                    fields.yield7d !== undefined || fields.yield14d !== undefined
                      ? '已从截图识别，可带入表单'
                      : '截图未包含 7 日/14 日年化：下一步可手动填，留空则等每日净值历史满 7/14 天后自动算出'
                  }
                />
                {fields.profit !== undefined && (
                  <Row
                    label="持仓收益"
                    value={`${fields.profit >= 0 ? '+' : ''}${fmtMoney(fields.profit)}${
                      fields.profitRate !== undefined ? `（${fields.profitRate}%）` : ''
                    }`}
                  />
                )}
                {fields.status && (
                  <Row
                    label="状态"
                    value={fields.status === 'redeem' ? '赎（可赎回）' : '持（持有中）'}
                  />
                )}
              </div>
            </div>

            {rawText && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowRaw((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] text-muted"
                >
                  <FileText className="h-3 w-3" />
                  {showRaw ? '收起识别原文' : '查看识别原文'}
                </button>
                {showRaw && (
                  <pre className="no-scrollbar mt-1.5 max-h-[120px] overflow-auto whitespace-pre-wrap break-all rounded-[8px] bg-[#F7F8FA] p-2.5 text-[10px] leading-[16px] text-muted">
                    {rawText}
                  </pre>
                )}
              </div>
            )}
          </>
        )}

        {ready && (
          <button
            type="button"
            onClick={() => onUse(buildPrefill())}
            className="h-[42px] w-full rounded-[10px] bg-gradient-to-r from-[#FF9A42] to-[#FF5D1C] text-[14px] font-semibold text-white active:opacity-90"
          >
            填入表单并确认
          </button>
        )}

        {phase === 'running' && (
          <div className="flex items-center justify-center gap-1.5 text-[11px] text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            首次识别需在本机加载约 8MB 识别引擎与模型，之后离线也可复用
          </div>
        )}
      </div>
    </Sheet>
  );
}
