import { createWorkBuddyCloud } from '@tencent-ai/workbuddy-cloud-sdk';
import type { CloudSession, CloudUser } from '@tencent-ai/workbuddy-cloud-sdk';
import type { LocalDatabaseState } from '../types';
import { hasRealHoldings } from '../data/mock';

/**
 * 云端账号与多设备同步（WorkBuddy 云服务）
 * - 登录方式：WorkBuddy 账号登录（网页授权，回调回到站点根路径）
 * - 数据表：public.app_state，每个账号一行（owner_id 主键 = auth.uid()），
 *   RLS 仅允许已登录用户读写自己的行；未登录访客（anon）无任何权限。
 * - 同步策略：本机优先离线可用；未登录只存本机；登录后按「本机是否有改动 + 改动时间」决定上传或拉取。
 */

/** 云服务 publicConfig（可安全出现在前端；页面需部署在 WorkBuddy 发布域名下，服务端按 Origin 精确匹配） */
export const CLOUD_PUBLIC_CONFIG = {
  endpoint: 'https://net-value-watch.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_yVCQ6m8c7qfYHGtgAdfu8l_CqfI1VSoTLePRT4P7JlcMijAWJ5rjPws',
} as const;

export const cloud = createWorkBuddyCloud({
  endpoint: CLOUD_PUBLIC_CONFIG.endpoint,
  oauthRelayBaseUrl: CLOUD_PUBLIC_CONFIG.oauthRelayBaseUrl,
  publishableKey: CLOUD_PUBLIC_CONFIG.publishableKey,
});

const TABLE = 'app_state';

/** 数据表为应用自有表，SDK 的未泛型客户端无法推断行结构，这里给出最小类型约束 */
interface LooseQuery {
  select(columns?: string): LooseQuery;
  maybeSingle(): Promise<{ data: unknown; error: { message?: string } | null }>;
  upsert(
    values: Record<string, unknown>,
    options?: { onConflict?: string },
  ): Promise<{ error: { message?: string } | null }>;
}
interface LooseDatabase {
  from(table: string): LooseQuery;
}
const db = cloud.database as unknown as LooseDatabase;
const META_KEY = 'net-value-watch:cloud-meta';
const CALLBACK_KEYS = ['code', 'state', 'provider'];

/* ------------------------------- 本机同步元信息 ------------------------------- */

export interface CloudSyncMeta {
  /** 最近一次确认归属的账号 uid */
  ownerId?: string;
  /** 本机有未上传的改动时记录改动的毫秒时间戳 */
  dirtyAt?: number;
  /** 最近一次与云端同步成功的时间（ISO） */
  lastSyncedAt?: string;
}

export function readSyncMeta(): CloudSyncMeta {
  try {
    const raw = window.localStorage.getItem(META_KEY);
    return raw ? (JSON.parse(raw) as CloudSyncMeta) : {};
  } catch {
    return {};
  }
}

export function writeSyncMeta(meta: CloudSyncMeta): void {
  try {
    window.localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    // 存储不可用时忽略，仅影响下次冲突判断
  }
}

/** 用户在本机修改了数据：打上「待同步」标记（未登录也会记录，首次登录时可判断上传还是拉取） */
export function markLocalDirty(): void {
  const meta = readSyncMeta();
  meta.dirtyAt = Date.now();
  writeSyncMeta(meta);
}

export function hasPendingLocalChanges(): boolean {
  return Boolean(readSyncMeta().dirtyAt);
}

/* ---------------------------------- 登录授权 ---------------------------------- */

export interface CloudAuthCallbackResult {
  session: CloudSession | null;
  error: string | null;
  handled: boolean;
}

/**
 * 应用启动时（登录守卫之前）无条件调用一次：
 * 处理 WorkBuddy 登录回调 ?code=&state=&provider=workbuddy，成功后清理 URL 参数并保留其它业务参数。
 * 普通访问返回 { handled:false }。
 */
export async function handleCloudAuthCallback(): Promise<CloudAuthCallbackResult> {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('code') && !url.searchParams.has('error')) {
    return { session: null, error: null, handled: false };
  }
  const provider = url.searchParams.get('provider');
  if (provider !== 'workbuddy') {
    return { session: null, error: '授权回调缺少有效的登录方式，请重新登录', handled: true };
  }
  const { data, error } = await cloud.auth.handleWorkBuddyCallback();
  if (error) {
    return { session: null, error: error.message || '登录失败，请重试', handled: true };
  }
  if (data) {
    for (const key of CALLBACK_KEYS) url.searchParams.delete(key);
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    return { session: data, error: null, handled: true };
  }
  return { session: null, error: null, handled: true };
}

/** 发起 WorkBuddy 账号登录：同标签页跳转到授权页（本地 PKCE 证明存在当前标签页，必须同标签页跳转） */
export async function startWorkBuddySignIn(): Promise<void> {
  const back = new URL(window.location.href);
  back.pathname = '/';
  back.search = '';
  back.hash = '';
  const { data, error } = await cloud.auth.signInWithOAuth({
    provider: 'workbuddy',
    redirectTo: back.toString(),
  });
  if (error) throw new Error(error.message || '无法发起登录，请稍后重试');
  window.location.assign(data.url);
}

/** 读取当前会话（会自动续期临近过期的 token） */
export async function getCloudSession(): Promise<CloudSession | null> {
  const { data, error } = await cloud.auth.getSession();
  if (error) return null;
  return data;
}

/** 退出登录：清本地会话，本机持仓仍保留 */
export async function signOutCloud(): Promise<void> {
  await cloud.auth.signOut();
}

/* ---------------------------------- 数据同步 ---------------------------------- */

interface CloudRow {
  owner_name: string | null;
  state: LocalDatabaseState;
  updated_at: string;
}

function sanitizeState(raw: unknown): LocalDatabaseState | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Partial<LocalDatabaseState>;
  if (!Array.isArray(s.products) || !Array.isArray(s.holdings)) return null;
  return s as LocalDatabaseState;
}

export async function pullCloudState(): Promise<{ row: CloudRow | null; error: string | null }> {
  const { data, error } = await db
    .from(TABLE)
    .select('owner_name, state, updated_at')
    .maybeSingle();
  if (error) return { row: null, error: error.message || '读取云端数据失败' };
  return { row: (data as CloudRow | null) ?? null, error: null };
}

export async function pushCloudState(
  state: LocalDatabaseState,
  ownerName: string | null,
): Promise<{ updatedAt: string | null; error: string | null }> {
  const updatedAt = new Date().toISOString();
  // 不上传 owner_id：由数据库 DEFAULT auth.uid() 填入，并由 RLS 校验只能是本人
  const { error } = await db
    .from(TABLE)
    .upsert({ owner_name: ownerName, state: JSON.parse(JSON.stringify(state)) as Record<string, unknown>, updated_at: updatedAt }, { onConflict: 'owner_id' });
  if (error) return { updatedAt: null, error: error.message || '上传云端失败' };
  return { updatedAt, error: null };
}

/**
 * 当前页面是否运行在支持云端登录的域名下：
 * WorkBuddy 云站点（*.workbuddy.host）或本地调试；GitHub Pages 免登录分享版不支持登录同步。
 */
export function isCloudHosting(): boolean {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h.endsWith('.workbuddy.host');
}

export interface CloudReconcileOutcome {
  action: 'pull' | 'push' | 'none';
  state?: LocalDatabaseState;
  message: string;
}

/**
 * 登录成功 / 手动同步时的对账：
 * - 本机只有示例数据（或没有真实持仓）：绝不上传，云端有数据就拉取云端，避免示例数据覆盖真实持仓
 * - 云端没有数据：本机有真实持仓才首次上传（换账号时不自动上传上一个账号的本机数据）
 * - 云端有数据且本机无改动：拉取云端
 * - 两边都有：本机改动时间晚于云端 → 上传；否则以云端为准
 */
export async function reconcileCloudState(
  localState: LocalDatabaseState,
  user: CloudUser,
  opts: { manual?: boolean } = {},
): Promise<CloudReconcileOutcome> {
  const meta = readSyncMeta();
  const pulled = await pullCloudState();
  if (pulled.error) return { action: 'none', message: `云端读取失败：${pulled.error}` };
  const remote = pulled.row;
  const knownOwner = meta.ownerId;
  const sameOwner = !knownOwner || knownOwner === user.id;
  const dirtyAt = meta.dirtyAt ?? 0;
  const remoteTime = remote ? Date.parse(remote.updated_at) || 0 : 0;
  const localHasData = hasRealHoldings(localState);

  const doPush = async (message: string): Promise<CloudReconcileOutcome> => {
    const res = await pushCloudState(localState, user.name ?? null);
    if (res.error) return { action: 'none', message: `上传云端失败：${res.error}` };
    writeSyncMeta({ ownerId: user.id, lastSyncedAt: res.updatedAt ?? new Date().toISOString() });
    return { action: 'push', message };
  };

  const doPull = (message: string): CloudReconcileOutcome => {
    const state = sanitizeState(remote?.state);
    if (!state) return { action: 'none', message: '云端数据格式无法识别，已保留本机数据' };
    writeSyncMeta({ ownerId: user.id, lastSyncedAt: new Date().toISOString() });
    return { action: 'pull', state, message };
  };

  if (opts.manual) {
    if (remote && (!dirtyAt || !localHasData)) return doPull('已从云端更新本机数据');
    if (!remote && !localHasData) {
      writeSyncMeta({ ownerId: user.id, lastSyncedAt: new Date().toISOString() });
      return {
        action: 'none',
        message: '云端暂无数据；本机当前是示例数据，录入你的持仓后会自动备份到云端',
      };
    }
    return doPush('已同步到云端（仅你的账号可见）');
  }

  if (!remote) {
    if (!localHasData) {
      writeSyncMeta({ ownerId: user.id, lastSyncedAt: new Date().toISOString() });
      return {
        action: 'none',
        message: '已登录；云端暂无持仓数据，本机当前是示例数据，录入你的持仓后会自动备份',
      };
    }
    if (!sameOwner) {
      writeSyncMeta({ ...meta, ownerId: user.id });
      return {
        action: 'none',
        message: '已登录；云端暂无该账号数据，本机原数据未自动上传（需要时点「立即同步」）',
      };
    }
    return doPush('已把本机数据备份到你的云端账号');
  }

  // 本机只有示例数据：一律以云端为准，绝不用示例数据覆盖云端真实持仓
  if (!localHasData) return doPull('已从云端载入你的持仓');

  // 换了账号且云端已有该账号数据：一律以云端为准，避免把上一个账号的本机数据传进新账号
  if (!sameOwner) return doPull('已载入当前账号的云端数据');

  if (dirtyAt > remoteTime) return doPush('本机较新的改动已同步到云端');
  return doPull('已从云端载入你的数据');
}
