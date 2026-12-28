import { useEffect, useRef, useState } from 'react';
import { ClipboardCopy, ClipboardPaste, Cloud, Database, Download, LogIn, LogOut, RefreshCw, Share, ShieldCheck, Trash2, Upload, Wifi, WifiOff } from 'lucide-react';
import { useStore } from '../services/store';
import { isCloudHosting } from '../services/cloud';
import { isIOSDevice, isStandaloneMode, subscribeOnlineStatus } from '../services/pwa';
import { decodeTransfer, encodeTransfer } from '../lib/transfer';
import { OFFICIAL_ADAPTER_SPECS } from '../adapters/SourceAdapter';
import type { YieldMode } from '../types';

function formatSyncTime(iso: string | null): string {
  if (!iso) return '尚未同步';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '尚未同步';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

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
    cloudUser,
    cloudChecked,
    cloudSyncing,
    cloudBusyLogin,
    cloudLastSyncAt,
    signInCloud,
    signOutCloud,
    syncCloudNow,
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
          个人持仓默认仅保存在本机 {storageMode}；登录 WorkBuddy 账号后，持仓、净值记录与设置会同步到你的专属云端空间，
          云端数据表按账号行级隔离（RLS），只有你登录的账号能读写自己的数据，其他人和未登录访客都读不到。
          不读取银行账号密码、短信验证码或账户后台数据；仅访问公开产品净值页面与打新公开披露信息，不提供申购或代销服务。
        </p>
      </div>

      <div className="mt-3 rounded-[12px] bg-white p-3.5 shadow-card">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            <Cloud className="h-4 w-4 text-brand" />
            <span>云端同步 · 仅本人可见</span>
          </div>
          {cloudUser && (
            <span
              className={`rounded-full px-2 py-[2px] text-[10px] ${
                cloudSyncing ? 'bg-[#FFF1E6] text-brand' : 'bg-[#EEF9F3] text-[#0FA968]'
              }`}
            >
              {cloudSyncing ? '同步中…' : '已登录'}
            </span>
          )}
        </div>
        {!cloudChecked ? (
          <p className="mt-2 text-[11px] leading-[17px] text-muted">正在检查登录状态…</p>
        ) : !cloudUser ? (
          !isCloudHosting() ? (
            <>
              <p className="mt-1.5 text-[11px] leading-[17px] text-muted">
                当前是<strong className="font-medium text-ink">免登录分享版</strong>（朋友访问地址）：数据只保存在这台设备的浏览器里，
                <strong className="font-medium text-ink">不会同步到云端</strong>，换设备或清浏览器数据就会丢失。
              </p>
              <p className="mt-1.5 text-[11px] leading-[17px] text-muted">
                要登录并同步自己的持仓，请用发布者给你的<strong className="font-medium text-ink">专属登录链接</strong>打开本应用。
                如果这台手机里已经录了持仓，可先点下方「复制迁移码」，再到登录链接里点「粘贴迁移码」导入，导入后会自动上传云端。
              </p>
            </>
          ) : (
            <>
              <p className="mt-1.5 text-[11px] leading-[17px] text-muted">
                当前未登录：数据只保存在本机，换手机或清浏览器数据会丢失。登录 WorkBuddy 账号后，持仓、净值记录与设置会自动备份到你的专属云端空间，
                换设备登录同一账号即可恢复；云端按账号隔离，仅你自己可见。
              </p>
              <button
                type="button"
                onClick={() => void signInCloud()}
                disabled={cloudBusyLogin}
                className="mt-2.5 flex h-[38px] w-full items-center justify-center gap-1.5 rounded-[8px] bg-brand text-[13px] font-medium text-white disabled:opacity-70"
              >
                <LogIn className="h-4 w-4" />
                {cloudBusyLogin ? '正在前往 WorkBuddy 授权…' : '使用 WorkBuddy 账号登录并同步'}
              </button>
              <p className="mt-1.5 text-[10px] leading-[15px] text-muted">
                未登录也可以继续离线使用；登录只用于把你自己的数据存到你自己的账号下。
              </p>
            </>
          )
        ) : (
          <>
            <div className="mt-2 flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-light to-brand text-[14px] font-semibold text-white">
                {(cloudUser.name || cloudUser.email || '我').slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-ink">
                  {cloudUser.name || cloudUser.email || '已登录 WorkBuddy 账号'}
                </div>
                <div className="mt-0.5 truncate text-[10px] text-muted">
                  {cloudSyncing ? '正在与云端同步…' : `上次同步：${formatSyncTime(cloudLastSyncAt)}`}
                </div>
              </div>
            </div>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void syncCloudNow()}
                disabled={cloudSyncing}
                className="flex h-[34px] items-center justify-center gap-1.5 rounded-[8px] bg-[#FFF3E8] text-[12px] font-medium text-brand disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${cloudSyncing ? 'animate-spin' : ''}`} />
                立即同步
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('退出登录后，本机数据仍保留但不再自动同步。确定退出？')) {
                    void signOutCloud();
                  }
                }}
                className="flex h-[34px] items-center justify-center gap-1.5 rounded-[8px] bg-[#F7F8FA] text-[12px] text-ink"
              >
                <LogOut className="h-3.5 w-3.5 text-muted" />
                退出登录
              </button>
            </div>
            <p className="mt-2 text-[10px] leading-[15px] text-muted">
              数据仅本人可见：云端表按账号行级隔离，只有当前登录账号能读写自己的数据；每次修改会自动同步（约 1–2 秒内）。
            </p>
          </>
        )}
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
          本地存储：{storageMode} · 未登录时清除浏览器数据会丢失，可用下方「导出 JSON」或「复制迁移码」备份；登录后自动同步到云端。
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
            accept="application/json,.json,text/plain"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                await importJSON(await decodeTransfer(await file.text()));
              } catch {
                showToast('导入失败：备份格式不正确');
              }
              e.target.value = '';
            }}
          />
        </div>
        <div className="grid grid-cols-2 gap-2 pb-3">
          <button
            type="button"
            onClick={async () => {
              try {
                const code = await encodeTransfer(await exportJSON());
                try {
                  await navigator.clipboard.writeText(code);
                  showToast('迁移码已复制；到登录链接的「我的 → 粘贴迁移码」导入即可');
                } catch {
                  window.prompt('复制下面这段迁移码，到登录链接里「粘贴迁移码」导入：', code);
                }
              } catch {
                showToast('生成迁移码失败，请改用导出 JSON');
              }
            }}
            className="flex items-center justify-center gap-1.5 rounded-[8px] bg-[#FFF3E8] py-2.5 text-[11px] font-medium text-brand"
          >
            <ClipboardCopy className="h-4 w-4" /> 复制迁移码
          </button>
          <button
            type="button"
            onClick={async () => {
              let text = '';
              try {
                text = await navigator.clipboard.readText();
              } catch {
                text = window.prompt('把刚才复制的迁移码粘贴到这里：') ?? '';
              }
              if (!text.trim()) return;
              try {
                await importJSON(await decodeTransfer(text));
              } catch {
                showToast('导入失败：剪贴板里不是有效的迁移码');
              }
            }}
            className="flex items-center justify-center gap-1.5 rounded-[8px] bg-[#F7F8FA] py-2.5 text-[11px] text-ink"
          >
            <ClipboardPaste className="h-4 w-4 text-brand" /> 粘贴迁移码
          </button>
        </div>
        <p className="pb-3 text-[10px] leading-[15px] text-muted">
          迁移码 = 本机全部持仓与净值记录的压缩文本，用于在「免登录分享版」和「专属登录链接」之间搬数据，或在换手机时快速迁移；请勿发给不信任的人。
        </p>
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
          <RefreshCw className="h-3.5 w-3.5" /> 立即刷新官网净值
        </button>
        <p className="mb-2.5 text-[10px] leading-[16px] text-muted">
          已配置云端定时任务：每天自动抓取两次中国银行官网「代销理财产品净值」公开列表（约 9,500+ 只，含中银理财及招行、交银、兴银等代销产品），
          打开 App 时会自动同步最新净值并重算持仓年化与 7/14 日收益；不在该列表中的产品仍可在产品详情手动补录。
        </p>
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
