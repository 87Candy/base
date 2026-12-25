export function TopBar({ title = '净值观察 · 持仓' }: { title?: string }) {
  return (
    <header
      className="safe-top shrink-0 text-white"
      style={{
        background: 'linear-gradient(96deg, #FF9D48 0%, #FF7828 52%, #FF5D1C 100%)',
      }}
    >
      <div className="relative flex h-[52px] items-center justify-center px-4">
        <h1 className="text-[17px] font-semibold tracking-[0.3px]">{title}</h1>
      </div>
    </header>
  );
}
