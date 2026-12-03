import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkUpstreamAllowed } from './ssrf';

/**
 * 回归：走 HTTP 代理时连接层 safeLookup 不生效，应用层的 isBlockedByDNS 是唯一防线。
 * 它原先在 DNS 解析失败时 fail-open，等于「解析不出来就放行」——DNS 抖动或被投毒
 * 即可绕过内网拦截。这里锁定两条语义：
 * - 代理模式 + 解析失败 → 拒绝（fail-closed）
 * - 直连模式 + 解析失败 → 放行（保留原有可用性，连接层还会再校验一次）
 */
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const lookup = () =>
    Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND broken.invalid'), { code: 'ENOTFOUND' }));
  return { ...actual, lookup, default: { ...(actual.default as object), lookup } };
});

const BROKEN = 'https://broken.invalid/a.m3u8';

describe('isBlockedByDNS 在代理模式下的 fail-closed 语义', () => {
  const saved = {
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
    NO_PROXY: process.env.NO_PROXY,
  };

  beforeEach(() => {
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
    process.env.NO_PROXY = '';
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('配置了出网代理、域名解析失败时拒绝', async () => {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:3128';
    await expect(checkUpstreamAllowed(BROKEN)).resolves.toMatchObject({ ok: false });
  });

  it('直连模式下保持放行，交给连接层再校验', async () => {
    await expect(checkUpstreamAllowed(BROKEN)).resolves.toEqual({ ok: true });
  });
});
