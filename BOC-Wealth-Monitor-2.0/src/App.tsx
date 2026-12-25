import { useState } from 'react';
import type { TabKey } from './types';
import { StoreProvider, useStore } from './services/store';
import { PhoneShell } from './components/PhoneShell';
import { TopBar } from './components/TopBar';
import { BottomNav } from './components/BottomNav';
import { FabMenu, type FabAction } from './components/FabMenu';
import { HoldingsPage } from './pages/HoldingsPage';
import { CalendarPage } from './pages/CalendarPage';
import { IpoPage } from './pages/IpoPage';
import { ProductsPage } from './pages/ProductsPage';
import { MinePage } from './pages/MinePage';
import { HoldingDetail } from './pages/HoldingDetail';
import { AddHoldingSheet, type HoldingPrefill } from './pages/AddHoldingSheet';
import { OcrImportSheet } from './pages/OcrImportSheet';
import { countSubscribable, resolveIpoSnapshot } from './lib/ipo';
import { todayISO } from './lib/format';

const TITLES: Record<TabKey, string> = {
  holdings: '净值观察 · 持仓',
  calendar: '净值观察 · 日历',
  ipo: '净值观察 · 打新',
  products: '净值观察 · 产品',
  mine: '净值观察 · 我的',
};

function AppBody() {
  const { db, ready, toast } = useStore();
  const [tab, setTab] = useState<TabKey>('holdings');
  const [fabOpen, setFabOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [ocrOpen, setOcrOpen] = useState(false);
  const [prefill, setPrefill] = useState<HoldingPrefill | null>(null);

  if (!ready) {
    return (
      <PhoneShell>
        <div className="flex flex-1 items-center justify-center text-[13px] text-muted">
          正在加载本机数据…
        </div>
      </PhoneShell>
    );
  }

  const handleAction = (action: FabAction) => {
    setFabOpen(false);
    if (action === 'add') {
      setPrefill(null);
      setAddOpen(true);
    } else if (action === 'ocr') {
      setPrefill(null);
      setOcrOpen(true);
    } else if (action === 'updateNav') {
      const first = db.holdings[0];
      if (first) setDetailId(first.productId);
    } else if (action === 'watchlist') {
      setTab('products');
    }
  };

  const ipoOpenCount = countSubscribable(resolveIpoSnapshot(db.ipoSnapshot).products, todayISO());

  return (
    <PhoneShell>
      <TopBar title={TITLES[tab]} />

      <main className="flex min-h-0 flex-1 flex-col">
        {tab === 'holdings' && <HoldingsPage onSelect={setDetailId} />}
        {tab === 'calendar' && <CalendarPage />}
        {tab === 'ipo' && <IpoPage />}
        {tab === 'products' && <ProductsPage />}
        {tab === 'mine' && <MinePage />}
      </main>

      <BottomNav active={tab} onChange={setTab} ipoBadge={ipoOpenCount > 0 ? String(ipoOpenCount) : undefined} />

      <FabMenu
        open={fabOpen}
        onToggle={() => setFabOpen(true)}
        onClose={() => setFabOpen(false)}
        onAction={handleAction}
      />

      {detailId && <HoldingDetail productId={detailId} onClose={() => setDetailId(null)} />}

      <AddHoldingSheet open={addOpen} onClose={() => setAddOpen(false)} prefill={prefill} />

      <OcrImportSheet
        open={ocrOpen}
        onClose={() => setOcrOpen(false)}
        onUse={(p) => {
          setOcrOpen(false);
          setPrefill(p);
          setAddOpen(true);
        }}
      />

      {toast && (
        <div className="pointer-events-none absolute bottom-[96px] left-1/2 z-[60] max-w-[88%] -translate-x-1/2 rounded-full bg-[#2B303A]/92 px-4 py-2 text-center text-[12px] text-white shadow-lg">
          {toast}
        </div>
      )}
    </PhoneShell>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <AppBody />
    </StoreProvider>
  );
}
