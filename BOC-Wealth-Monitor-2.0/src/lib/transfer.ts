/**
 * 跨链接 / 跨设备迁移数据的紧凑文本（gzip + base64，前缀 NVW1:）。
 * 用于把免登录分享版（GitHub Pages）本机录入的持仓搬到登录版（云站点），
 * 不依赖文件下载，手机端复制粘贴即可。浏览器不支持压缩时退回原始 JSON 文本。
 */
const PREFIX = 'NVW1:';

export async function encodeTransfer(json: string): Promise<string> {
  if (typeof CompressionStream === 'undefined') return json;
  try {
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return PREFIX + btoa(bin);
  } catch {
    return json;
  }
}

export async function decodeTransfer(text: string): Promise<string> {
  const t = text.trim();
  if (!t.startsWith(PREFIX)) return t;
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压迁移码，请改用导出 JSON 文件');
  }
  const bin = atob(t.slice(PREFIX.length));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}
