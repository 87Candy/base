import { CalendarDays, PieChart, Rocket, UserRound, Wallet } from 'lucide-react';
import type { TabKey } from '../types';

const ITEMS: { key: TabKey; label: string; Icon: typeof Wallet; badge?: string }[] = [
  { key: 'holdings', label: '持仓', Icon: Wallet },
  { key: 'calendar', label: '日历', Icon: CalendarDays, badge: '17' },
  { key: 'ipo', label: '打新', Icon: Rocket },
  { key: 'products', label: '产品', Icon: PieChart },
  { key: 'mine', label: '我的', Icon: UserRound },
];

export function BottomNav({
  active,
  onChange,
  ipoBadge,
}: {
  active: TabKey;
  onChange: (tab: TabKey) => void;
  ipoBadge?: string;
}) {
  return (
    <nav className="safe-bottom shrink-0 border-t border-[#EAECEF] bg-white">
      <div className="grid h-[56px] grid-cols-5">
        {ITEMS.map(({ key, label, Icon, badge }) => {
          const isActive = active === key;
          const shownBadge = key === 'ipo' ? ipoBadge : badge;
          return (
            <button
              key={key}
              type="button"
              onClick={() => onChange(key)}
              className={`flex flex-col items-center justify-center gap-[2px] ${
                isActive ? 'text-brand' : 'text-[#9098A5]'
              }`}
            >
              <span className="relative">
                <Icon className="h-[21px] w-[21px]" strokeWidth={isActive ? 2.3 : 1.9} />
                {shownBadge && (
                  <span className="absolute -right-[11px] -top-[5px] flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-[#FF5A36] px-[3px] text-[9px] font-semibold leading-none text-white">
                    {shownBadge}
                  </span>
                )}
              </span>
              <span className="text-[10px] font-medium leading-[14px]">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
