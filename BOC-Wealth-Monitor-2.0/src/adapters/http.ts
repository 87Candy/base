import { Capacitor, CapacitorHttp, type HttpResponse } from '@capacitor/core';
import type { AdapterResult, FetchConfig } from '../types';

/**
 * 公开页面/接口请求封装：
 * - Android 原生环境使用 CapacitorHttp 绕过 WebView CORS
 * - Web 预览环境使用 fetch（如目标站点无 CORS 头会被浏览器拦截，自动降级）
 * - 不携带任何账户凭据、不模拟登录、不绕过验证码
 */
export async function requestPublic(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    body?: Record<string, unknown>;
    /** 非 JSON 表单（如交银理财 REQ_MESSAGE=...）；提供后优先于 body 发送 */
    rawBody?: string;
    config: FetchConfig;
    extraHeaders?: Record<string, string>;
  },
): Promise<AdapterResult<string>> {
  const { method = 'GET', body, rawBody, config, extraHeaders = {} } = options;
  const headers: Record<string, string> = {
    'User-Agent': config.userAgent,
    Referer: config.referer,
    Accept: 'application/json, text/html, */*',
    ...extraHeaders,
  };
  if (body && method === 'POST' && rawBody === undefined) headers['Content-Type'] = 'application/json';
  const payload = rawBody ?? (body ? JSON.stringify(body) : undefined);

  let lastMessage = '数据源暂不可用';
  for (let attempt = 0; attempt <= config.retries; attempt += 1) {
    try {
      if (Capacitor.isNativePlatform()) {
        const res: HttpResponse = await CapacitorHttp.request({
          url,
          method,
          headers,
          data: payload,
          connectTimeout: config.timeoutMs,
          readTimeout: config.timeoutMs,
        });
        if (res.status >= 200 && res.status < 300) {
          return { ok: true, data: typeof res.data === 'string' ? res.data : JSON.stringify(res.data) };
        }
        lastMessage = `数据源暂不可用 (HTTP ${res.status})`;
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), config.timeoutMs);
        try {
          const res = await fetch(url, {
            method,
            headers,
            body: payload,
            signal: controller.signal,
          });
          if (res.ok) return { ok: true, data: await res.text() };
          lastMessage = `数据源暂不可用 (HTTP ${res.status})`;
        } finally {
          clearTimeout(timer);
        }
      }
    } catch {
      lastMessage = '数据源暂不可用（网络或跨域受限）';
    }
  }
  return { ok: false, data: '', message: lastMessage };
}
