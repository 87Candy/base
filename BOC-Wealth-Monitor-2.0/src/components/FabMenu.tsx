import { Camera, FilePlus2, Plus, SlidersHorizontal, Star } from 'lucide-react';
import { Sheet } from './Sheet';

export type FabAction = 'add' | 'ocr' | 'updateNav' | 'watchlist';

const ACTIONS: { key: FabAction; label: string; desc: string; Icon: typeof Plus }[] = [
  { key: 'add', label: '新增持仓', desc: '选择产品并录入份额/本金', Icon: FilePlus2 },
  { key: 'ocr', label: '截图导入持仓', desc: '选择银行持仓截图，自动识别并预填表单', Icon: Camera },
  { key: 'updateNav', label: '手动更新净值', desc: '修正最新净值并重算持仓年化', Icon: SlidersHorizontal },
  { key: 'watchlist', label: '添加自选产品', desc: '前往产品页搜索并收藏', Icon: Star },
];

export function FabMenu({
  open,
  onToggle,
  onClose,
  onAction,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onAction: (action: FabAction) => void;
}) {
  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={onToggle}
          aria-label="新增操作"
          className="absolute bottom-[76px] right-[18px] z-30 flex h-[54px] w-[54px] items-center justify-center rounded-full bg-gradient-to-br from-[#FF9A42] to-[#FF5D1C] text-white shadow-fab transition active:scale-95"
        >
          <Plus className="h-[28px] w-[28px]" strokeWidth={2.4} />
        </button>
      )}
      <Sheet open={open} title="快捷操作" onClose={onClose}>
        <div className="space-y-2 pb-2">
          {ACTIONS.map(({ key, label, desc, Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => onAction(key)}
              className="flex w-full items-center gap-3 rounded-[10px] border border-[#F0F1F4] px-3.5 py-3 text-left active:bg-[#FFF7F1]"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[#FFF2E8] text-brand">
                <Icon className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0">
                <span className="block text-[14px] font-medium text-ink">{label}</span>
                <span className="block truncate text-[11px] text-muted">{desc}</span>
              </span>
            </button>
          ))}
        </div>
      </Sheet>
    </>
  );
}
