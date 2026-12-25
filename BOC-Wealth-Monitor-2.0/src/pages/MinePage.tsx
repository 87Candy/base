import { useEffect, useRef, useState } from 'react';
import { Database, Download, RefreshCw, Share, ShieldCheck, Trash2, Upload, Wifi, WifiOff } from 'lucide-react';
import { useStore } from '../services/store';
import { isIOSDevice, isStandaloneMode, subscribeOnlineStatus } from '../services/pwa';
import { OFFICIAL_ADAPTER_SPECS } from '../adapters/SourceAdapter';
import type { YieldMode } from '../types';

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function MinePage() {
  const {
    db,
    updateSettings,
    syncPublicData,
    exportJSON,
    exportCSV,
    importJSON,
    clearAll,
    showToast,
    storageMode,
  } = useStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const standalone = isStandaloneMode();
  const ios = isIOSDevice();

  useEffect(() => subscribeOnlineStatus(setOnline), []);

  const sourceRows = [
    { id: 'mock', name: '内置缓存 / 示例数据', note: '离线可用，自动降级' },
    ...OFFICIAL_ADAPTER_SPECS.map((s) => ({ id: s.id, name: s.name, note: s.note })),
  ];

  return (
    <div className="no-scrollbar flex-1 overflow-y-auto px-2.5 pb-[104px] pt-2.5">
      <div className="rounded-[12px] bg-white p-3.5 shadow-card">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
          <ShieldCheck className="h-4 w-4 text-brand" />
          <span>隐私与合规</span>
        </div>
        <p className="mt-1.5 text-[11px] leading-[17px] text-muted">
          个人持仓仅保存在本机 {storageMode}，不上传云端；不登录、不读取银行账号密码、
          短信验证码或账户后台数据；仅访问公开产品净值页面与打新公开披露信息，不提供申购或代销服务。
        </p>
      </div>

      <div className="mt-3 rounded-[12px] bg-white p-3.5 shadow-card">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            <Share className="h-4 w-4 text-brand" />
            <span>安装到主屏幕</span>
          </div>
          <span
            className={`flex items-center gap-1 rounded-full px-2 py-[2px] text-[10px] ${
              online ? 'bg-[#EEF9F3] text-[#0FA968]' : 'bg-[#FFF1E6] text-brand'
            }`}
          >
            {online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {online ? '在线' : '离线可用'}
          </span>
        </div>
        {standalone ? (
          <p className="mt-1.5 text-[11px] leading-[17px] text-muted">
            已以独立全屏模式运行，静态资源已缓存，断网也可打开并查看本机持仓。
          </p>
        ) : (
          <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] leading-[17px] text-muted">
            {ios ? (
              <>
                <li>在 iPhone Safari 中打开本页（局域网或 HTTPS 地址）。</li>
                <li>点击底部「分享」图标，选择「添加到主屏幕」。</li>
                <li>桌面出现橙色「净值观察」图标，点开即全屏运行，无需 App Store 或开发者账号。</li>
              </>
            ) : (
              <>
                <li>用浏览器菜单选择「安装应用 / 添加到主屏幕」。</li>
                <li>iPhone 请使用 Safari 的「分享 → 添加到主屏幕」。</li>
              </>
            )}
          </ol>
        )}
        <div className="mt-2 rounded-[8px] bg-[#F7F8FA] px-2.5 py-2 text-[10px] leading-[15px] text-muted">
          本地存储：{storageMode} · 更新前请先用下方「导出 JSON」备份，避免清理浏览器数据导致丢失。
        </div>
      </div>

      <div className="mb-2 mt-3 px-1 text-[12px] font-semibold text-ink">本地数据</div>
      <div className="rounded-[12px] bg-white px-3.5 py-1 shadow-card">
        <div className="flex justify-between border-b border-[#F2F3F6] py-2.5 text-[12px]">
          <span className="text-muted">产品 / 持仓 / 净值记录</span>
          <span className="font-medium tabular-nums">
            {db.products.length} / {db.holdings.length} / {db.navHistory.length}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2 py-3">
          <button
            type="button"
            onClick={async () => {
              download('净值观察-备份.json', await exportJSON(), 'application/json');
              showToast('已导出 JSON 备份');
            }}
            className="flex flex-col items-center gap-1 rounded-[8px] bg-[#F7F8FA] py-2.5 text-[11px] text-ink"
          >
            <Download className="h-4 w-4 text-brand" /> 导出 JSON
          </button>
          <button
            type="button"
            onClick={async () => {
              download('净值观察-持仓.csv', await exportCSV(), 'text/csv;charset=utf-8');
              showToast('已导出 CSV 表格');
            }}
            className="flex flex-col items-center gap-1 rounded-[8px] bg-[#F7F8FA] py-2.5 text-[11px] text-ink"
          >
            <Download className="h-4 w-4 text-brand" /> 导出 CSV
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex flex-col items-center gap-1 rounded-[8px] bg-[#F7F8FA] py-2.5 text-[11px] text-ink"
          >
            <Upload className="h-4 w-4 text-brand" /> 导入备份
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                await importJSON(await file.text());
              } catch {
                showToast('导入失败：备份格式不正确');
              }
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <div className="mb-2 mt-3 px-1 text-[12px] font-semibold text-ink">数据源开关</div>
      <div className="rounded-[12px] bg-white px-3.5 py-1 shadow-card">
        {sourceRows.map((row) => {
          const enabled = Boolean(db.settings.sources[row.id]);
          return (
            <div
              key={row.id}
              className="flex items-center justify-between gap-2 border-b border-[#F2F3F6] py-2.5 last:border-0"
            >
              <div className="min-w-0">
                <div className="truncate text-[12px] font-medium text-ink">{row.name}</div>
                <div className="truncate text-[10px] text-muted">{row.note}</div>
              </div>
              <button
                type="button"
                onClick={() => void updateSettings({ sources: { [row.id]: !enabled } })}
                className={`h-[22px] w-[38px] shrink-0 rounded-full p-[2px] transition ${
                  enabled ? 'bg-brand' : 'bg-[#D9DDE4]'
                }`}
              >
                <span
                  className={`block h-[18px] w-[18px] rounded-full bg-white shadow transition-transform ${
                    enabled ? 'translate-x-[16px]' : ''
                  }`}
                />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => void syncPublicData()}
          className="my-2.5 flex h-[36px] w-full items-center justify-center gap-1.5 rounded-[8px] bg-[#FFF3E8] text-[12px] font-medium text-brand"
        >
          <RefreshCw className="h-3.5 w-3.5" /> 手动刷新公开数据
        </button>
      </div>

      <div className="mb-2 mt-3 px-1 text-[12px] font-semibold text-ink">计算参数</div>
      <div className="rounded-[12px] bg-white px-3.5 py-1 shadow-card">
        <div className="flex items-center justify-between border-b border-[#F2F3F6] py-2.5 text-[12px]">
          <span className="text-muted">年化计息天数</span>
          <select
            value={db.settings.calc.annualDays}
            onChange={(e) =>
              void updateSettings({ calc: { annualDays: Number(e.target.value) } })
            }
            className="rounded-[6px] bg-[#F4F5F7] px-2 py-1 text-[12px] text-ink outline-none"
          >
            <option value={365}>365 天</option>
            <option value={360}>360 天</option>
          </select>
        </div>
        {(['yield7dMode', 'yield14dMode'] as const).map((key) => (
          <div
            key={key}
            className="flex items-center justify-between border-b border-[#F2F3F6] py-2.5 text-[12px]"
          >
            <span className="text-muted">{key === 'yield7dMode' ? '7日收益公式' : '14日收益公式'}</span>
            <select
              value={db.settings.calc[key]}
              onChange={(e) =>
                void updateSettings({ calc: { [key]: e.target.value as YieldMode } })
              }
              className="rounded-[6px] bg-[#F4F5F7] px-2 py-1 text-[12px] text-ink outline-none"
            >
              <option value="navChange">区间涨幅</option>
              <option value="annualized">折算年化</option>
            </select>
          </div>
        ))}
        <div className="flex items-center justify-between py-2.5 text-[12px]">
          <span className="text-muted">缺失收益率自动由净值计算</span>
          <button
            type="button"
            onClick={() =>
              void updateSettings({
                calc: { autoCalcMissingYield: !db.settings.calc.autoCalcMissingYield },
              })
            }
            className={`h-[22px] w-[38px] rounded-full p-[2px] ${
              db.settings.calc.autoCalcMissingYield ? 'bg-brand' : 'bg-[#D9DDE4]'
            }`}
          >
            <span
              className={`block h-[18px] w-[18px] rounded-full bg-white shadow transition-transform ${
                db.settings.calc.autoCalcMissingYield ? 'translate-x-[16px]' : ''
              }`}
            />
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          if (window.confirm('确定清空本机所有持仓与净值记录并恢复示例数据吗？')) void clearAll();
        }}
        className="mt-3 flex h-[40px] w-full items-center justify-center gap-1.5 rounded-[10px] bg-white text-[13px] text-[#E54335] shadow-card"
      >
        <Trash2 className="h-4 w-4" />
        <Database className="h-3.5 w-3.5" /> 清空本机数据
      </button>
    </div>
  );
}
