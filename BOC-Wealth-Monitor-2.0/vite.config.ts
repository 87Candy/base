import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import https from 'node:https';

// 浦银理财官网仍使用旧式 TLS 重协商，Node 默认拒绝；仅在开发代理放行该站点（SSL_OP_LEGACY_SERVER_CONNECT）
const spdbLegacyTlsAgent = new https.Agent({ secureOptions: 0x4, keepAlive: true });

/** 仅开发模式：把打新页的公开数据请求转发到各机构官网（公开页面/接口，不登录、不绕过验证） */
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      // 中银理财官网（自营新品/详情页）
      '/bocwm-api': {
        target: 'https://www.bocwm.cn',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.replace(/^\/bocwm-api/, ''),
        headers: {
          Referer: 'https://www.bocwm.cn/html/2/151/184/index.html',
          Origin: 'https://www.bocwm.cn',
        },
      },
      // 中国银行官网「代销理财产品净值」列表（发现中国银行可买的代销上架新品）
      '/boc-nav-api': {
        target: 'https://www.bankofchina.com',
        changeOrigin: true,
        secure: false,
        rewrite: (path) => path.replace(/^\/boc-nav-api/, ''),
        headers: {
          Referer: 'https://www.bankofchina.com/sourcedb/srfd6_2024/',
        },
      },
      // 交银理财官网（产品详情 / 过往业绩，可比样本年化）
      '/bocomm-api': {
        target: 'https://www.bocommwm.com',
        changeOrigin: true,
        secure: false,
        rewrite: (path) => path.replace(/^\/bocomm-api/, ''),
        headers: {
          Referer: 'https://www.bocommwm.com/BankCommSite/jylc/cn/ProductDetails.html',
          Origin: 'https://www.bocommwm.com',
        },
      },
      // 浦银理财官网（过往业绩接口，可比样本年化）
      '/spdb-api': {
        target: 'https://www.spdb-wm.com',
        changeOrigin: true,
        secure: false,
        agent: spdbLegacyTlsAgent,
        rewrite: (path) => path.replace(/^\/spdb-api/, ''),
        headers: {
          Referer: 'https://www.spdb-wm.com/financialProducts/',
          Origin: 'https://www.spdb-wm.com',
        },
      },
    },
  },
});
