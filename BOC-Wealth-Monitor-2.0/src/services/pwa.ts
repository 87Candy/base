/** PWA 注册与 iOS Safari 主屏幕安装检测 */

export function registerPWA(): void {
  const secure =
    location.protocol === 'https:' ||
    location.hostname === '127.0.0.1' ||
    location.hostname === 'localhost';
  if (!('serviceWorker' in navigator) || !secure) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Service Worker 不可用时 App 仍可正常加载（本地数据不受影响）
    });
  });
}

export function isIOSDevice(): boolean {
  const ua = navigator.userAgent;
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isStandaloneMode(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
}

export function subscribeOnlineStatus(cb: (online: boolean) => void): () => void {
  const on = () => cb(true);
  const off = () => cb(false);
  window.addEventListener('online', on);
  window.addEventListener('offline', off);
  return () => {
    window.removeEventListener('online', on);
    window.removeEventListener('offline', off);
  };
}
