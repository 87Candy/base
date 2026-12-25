import React from 'react';
import { X } from 'lucide-react';

export function Sheet({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="absolute inset-0 z-40 flex flex-col justify-end">
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        className="absolute inset-0 bg-black/40"
      />
      <div className="relative z-10 flex max-h-[88%] flex-col rounded-t-[18px] bg-white shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-[#F0F1F4] px-4 py-3">
          <div className="text-[15px] font-semibold text-ink">{title}</div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full text-muted active:bg-[#F4F5F7]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="no-scrollbar overflow-y-auto px-4 pb-6 pt-3">{children}</div>
      </div>
    </div>
  );
}
