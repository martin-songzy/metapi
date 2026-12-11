import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { Sub2ApiAdapter } from './sub2api.js';

vi.mock('../siteProxy.js', () => ({
  withSiteProxyRequestInit: (_url: string, options: unknown) => options,
}));

describe('Sub2ApiAdapter', () => {
  let server: ReturnType<typeof createServer> | undefined;
  let baseUrl: string;
  let adapter: Sub2ApiAdapter;

  beforeEach(() => {
    adapter = new Sub2ApiAdapter();
  });

  afterEach(async () => {
    if (server) {
      const s = server;
      server = undefined;
      await new Promise<void>((resolve, reject) => {
        s.close((err?: Error) => (err ? reject(err) : resolve()));
      });
    }
  });

  function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void) {
    return new Promise<void>((resolve) => {
      server = createServer(handler);
      server.listen(0, '127.0.0.1', () => {
        const addr = server!.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  }

  it('detects sub2api from URL', async () => {
    expect(await adapter.detect('https://sub2api.example.com')).toBe(true);
    expect(await adapter.detect('https://example.com')).toBe(false);
  });

  it('detects sub2api by auth/me unauthorized envelope even without sub2api domain', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 'UNAUTHORIZED',
          message: 'Authorization header is required',
        }));
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 'API_KEY_REQUIRED',
          message: 'API key is required',
        }));
        return;
      }
      res.writeHead(404).end();
    });

    expect(await adapter.detect(baseUrl)).toBe(true);
  });

  it('does not mis-detect generic json 401 responses', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me' || req.url === '/v1/models') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Not Sub2</title></head><body></body></html>');
    });

    expect(await adapter.detect(baseUrl)).toBe(false);
  });

  it('reports checkin as unsupported when the site disables it', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/check-in' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { enabled: false },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const result = await adapter.checkin(baseUrl, 'token');
    expect(result.success).toBe(false);
    expect(result.message).toContain('not supported');
  });

  it('fetches balance from /api/v1/auth/me', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { id: 1, username: 'testuser', email: 'test@example.com', balance: 12.5 },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const balance = await adapter.getBalance(baseUrl, 'jwt-token');
    expect(balance.balance).toBeGreaterThan(0);
    expect(balance.used).toBe(0);
  });

  it('includes subscription summary from /api/v1/subscriptions/summary when available', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { id: 1, username: 'testuser', email: 'test@example.com', balance: 12.5 },
        }));
        return;
      }
      if (req.url === '/api/v1/subscriptions/summary') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            active_count: 1,
            total_used_usd: 3.75,
            subscriptions: [
              {
                id: 3,
                group_name: 'Pro',
                status: 'active',
                expires_at: '2026-04-01T00:00:00Z',
                monthly_used_usd: 3.75,
                monthly_limit_usd: 20,
              },
            ],
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const balance = await adapter.getBalance(baseUrl, 'jwt-token');
    expect(balance.subscriptionSummary).toEqual({
      activeCount: 1,
      totalUsedUsd: 3.75,
      subscriptions: [
        {
          id: 3,
          groupName: 'Pro',
          status: 'active',
          expiresAt: '2026-04-01T00:00:00.000Z',
          monthlyUsedUsd: 3.75,
          monthlyLimitUsd: 20,
        },
      ],
    });
  });

  it('falls back to active subscriptions when summary endpoint is unavailable', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { id: 1, username: 'testuser', email: 'test@example.com', balance: 12.5 },
        }));
        return;
      }
      if (req.url === '/api/v1/subscriptions/summary') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 404, message: 'not found' }));
        return;
      }
      if (req.url === '/api/v1/subscriptions/active') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: [
            {
              id: 9,
              group_name: 'Fallback',
              expires_at: '2026-05-01T00:00:00Z',
              monthly_used_usd: 2.5,
              monthly_limit_usd: 15,
            },
          ],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const balance = await adapter.getBalance(baseUrl, 'jwt-token');
    expect(balance.subscriptionSummary).toEqual({
      activeCount: 1,
      totalUsedUsd: 2.5,
      subscriptions: [
        {
          id: 9,
          groupName: 'Fallback',
          expiresAt: '2026-05-01T00:00:00.000Z',
          monthlyUsedUsd: 2.5,
          monthlyLimitUsd: 15,
        },
      ],
    });
  });

  it('fetches user info from /api/v1/auth/me', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { id: 1, username: 'testuser', email: 'test@example.com', balance: 5.0 },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const userInfo = await adapter.getUserInfo(baseUrl, 'jwt-token');
    expect(userInfo).not.toBeNull();
    expect(userInfo!.username).toBe('testuser');
  });

  it('falls back to email local part when username is empty', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { id: 1, username: '', email: 'alice@example.com', balance: 0 },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const userInfo = await adapter.getUserInfo(baseUrl, 'jwt-token');
    expect(userInfo!.username).toBe('alice');
  });

  it('fetches models via /v1/models', async () => {
    await startServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: [{ id: 'gpt-4o' }, { id: 'claude-3-opus' }],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const models = await adapter.getModels(baseUrl, 'jwt-token');
    expect(models).toEqual(['gpt-4o', 'claude-3-opus']);
  });

  it('fetches gemini models via /v1beta/models when ai base url already targets gemini endpoint', async () => {
    await startServer((req, res) => {
      if (req.url === '/v1beta/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash' },
            { name: 'models/gemini-2.5-pro' },
          ],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const models = await adapter.getModels(`${baseUrl}/v1beta`, 'gemini-key');
    expect(models).toEqual(['gemini-2.5-flash', 'gemini-2.5-pro']);
  });

  it('falls back to /v1beta/models when openai-compatible model endpoints are unavailable', async () => {
    await startServer((req, res) => {
      if (req.url === '/v1/models' || req.url === '/api/v1/models') {
        res.writeHead(404).end();
        return;
      }
      if (req.url === '/v1beta/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash-lite' },
            { name: 'models/gemini-3-pro-preview' },
          ],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const models = await adapter.getModels(baseUrl, 'gemini-key');
    expect(models).toEqual(['gemini-2.5-flash-lite', 'gemini-3-pro-preview']);
  });

  it('stops probe discovery on a valid empty catalog without trying other endpoints', async () => {
    const paths: Array<string | undefined> = [];
    await startServer((req, res) => {
      paths.push(req.url);
      res.end(JSON.stringify({ data: req.url === '/v1/models' ? [] : [{ id: 'fallback-model' }] }));
    });

    await expect(adapter.getProbeModels(baseUrl, 'sk-probe')).resolves.toEqual([]);
    expect(paths).toEqual(['/v1/models']);
    await expect(adapter.getModels(baseUrl, 'sk-probe')).resolves.toEqual(['fallback-model']);
  });

  it('uses the api/v1 model endpoint directly when the ai base already includes /api/v1', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: [{ id: 'gpt-4o-mini' }, { id: 'claude-3-5-sonnet' }],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const models = await adapter.getModels(`${baseUrl}/api/v1`, 'jwt-token');
    expect(models).toEqual(['gpt-4o-mini', 'claude-3-5-sonnet']);
  });

  it('fetches models via api key discovered from /api/v1/keys when JWT cannot call /v1/models directly', async () => {
    await startServer((req, res) => {
      const auth = req.headers.authorization || '';
      if (req.url === '/v1/models' && auth === 'Bearer jwt-token') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 'API_KEY_REQUIRED',
          message: 'API key is required',
        }));
        return;
      }
      if (req.url === '/api/v1/keys?page=1&page_size=100' && auth === 'Bearer jwt-token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              { id: 1, key: 'sk-sub2-active', name: 'default', status: 'active' },
              { id: 2, key: 'sk-sub2-disabled', name: 'old', status: 'inactive' },
            ],
          },
        }));
        return;
      }
      if (req.url === '/v1/models' && auth === 'Bearer sk-sub2-active') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          object: 'list',
          data: [{ id: 'gpt-4o-mini' }, { id: 'claude-3-5-sonnet' }],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const models = await adapter.getModels(baseUrl, 'jwt-token');
    expect(models).toEqual(['gpt-4o-mini', 'claude-3-5-sonnet']);
  });

  it('discovers an api key for gemini /v1beta/models when session JWT cannot call the endpoint directly', async () => {
    await startServer((req, res) => {
      const auth = req.headers.authorization || '';
      if (req.url === '/v1beta/models' && auth === 'Bearer jwt-token') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            code: 401,
            message: 'API key is required',
            status: 'UNAUTHENTICATED',
          },
        }));
        return;
      }
      if (req.url === '/api/v1/keys?page=1&page_size=100' && auth === 'Bearer jwt-token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              { id: 1, key: 'sk-sub2-gemini', name: 'gemini', status: 'active' },
            ],
          },
        }));
        return;
      }
      if (req.url === '/v1beta/models' && auth === 'Bearer sk-sub2-gemini') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash' },
            { name: 'models/gemini-3.1-pro-preview' },
          ],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const models = await adapter.getModels(`${baseUrl}/v1beta`, 'jwt-token');
    expect(models).toEqual(['gemini-2.5-flash', 'gemini-3.1-pro-preview']);
  });

  it('strips a bare antigravity suffix before listing api keys for jwt fallback', async () => {
    await startServer((req, res) => {
      const auth = req.headers.authorization || '';
      if (req.url === '/antigravity/v1beta/models' && auth === 'Bearer jwt-token') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            code: 401,
            message: 'API key is required',
            status: 'UNAUTHENTICATED',
          },
        }));
        return;
      }
      if (req.url === '/api/v1/keys?page=1&page_size=100' && auth === 'Bearer jwt-token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              { id: 1, key: 'sk-sub2-antigravity', name: 'gemini', status: 'active' },
            ],
          },
        }));
        return;
      }
      if (req.url === '/antigravity/v1beta/models' && auth === 'Bearer sk-sub2-antigravity') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash' },
            { name: 'models/gemini-2.5-pro' },
          ],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const models = await adapter.getModels(`${baseUrl}/antigravity`, 'jwt-token');
    expect(models).toEqual(['gemini-2.5-flash', 'gemini-2.5-pro']);
  });

  it('handles non-zero code as error in /api/v1/auth/me', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 401,
          message: 'token expired',
          data: null,
        }));
        return;
      }
      res.writeHead(404).end();
    });

    await expect(adapter.getBalance(baseUrl, 'expired-token')).rejects.toThrow();
  });

  it('login returns unsupported', async () => {
    const result = await adapter.login('http://localhost', 'user', 'pass');
    expect(result.success).toBe(false);
  });

  it('accepts bearer-prefixed access tokens when verifying session tokens', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        const auth = req.headers.authorization || '';
        if (auth !== 'Bearer jwt-token') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 401, message: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { id: 1, username: 'testuser', email: 'test@example.com', balance: 5.0 },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const result = await adapter.verifyToken(baseUrl, 'Bearer jwt-token');
    expect(result.tokenType).toBe('session');
    expect(result.userInfo?.username).toBe('testuser');
  });

  it('lists api keys when access token includes Bearer prefix', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/keys?page=1&page_size=100') {
        const auth = req.headers.authorization || '';
        if (auth !== 'Bearer jwt-token') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 401, message: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              { id: 11, key: 'sk-active', name: 'default', status: 'active' },
            ],
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const tokens = await adapter.getApiTokens(baseUrl, 'Bearer jwt-token');
    expect(tokens).toEqual([{ key: 'sk-active', name: 'default', enabled: true }]);
  });

  it('lists api keys from /api/v1/keys and picks active key as default api token', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/keys?page=1&page_size=100') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              { id: 10, key: 'sk-disabled', name: 'old', status: 'inactive' },
              { id: 11, key: 'sk-active', name: 'default', status: 'active' },
            ],
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const tokens = await adapter.getApiTokens(baseUrl, 'jwt-token');
    expect(tokens).toEqual([
      { key: 'sk-disabled', name: 'old', enabled: false },
      { key: 'sk-active', name: 'default', enabled: true },
    ]);
    expect(await adapter.getApiToken(baseUrl, 'jwt-token')).toBe('sk-active');
  });

  it('fetches user groups from /api/v1/groups', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/groups?page=1&page_size=100') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              { id: 1, name: 'default' },
              { id: 2, name: 'vip' },
            ],
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const groups = await adapter.getUserGroups(baseUrl, 'jwt-token');
    expect(groups).toEqual(['1', '2']);
  });

  it('fetches user groups from /api/v1/groups/available', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/groups/available') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: [
            { id: 5, name: 'basic' },
            { id: 6, name: 'pro' },
          ],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const groups = await adapter.getUserGroups(baseUrl, 'jwt-token');
    expect(groups).toEqual(['5', '6']);
  });

  it('falls back to infer groups from /api/v1/keys when group endpoint is unavailable', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/groups?page=1&page_size=100') {
        res.writeHead(404).end();
        return;
      }
      if (req.url === '/api/v1/groups') {
        res.writeHead(404).end();
        return;
      }
      if (req.url === '/api/v1/group?page=1&page_size=100') {
        res.writeHead(404).end();
        return;
      }
      if (req.url === '/api/v1/group') {
        res.writeHead(404).end();
        return;
      }
      if (req.url === '/api/v1/keys?page=1&page_size=100') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              { id: 11, key: 'sk-1', group_id: 7, status: 'active' },
              { id: 12, key: 'sk-2', group_id: 7, status: 'inactive' },
              { id: 13, key: 'sk-3', group_id: 9, status: 'active' },
            ],
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const groups = await adapter.getUserGroups(baseUrl, 'jwt-token');
    expect(groups).toEqual(['7', '9']);
  });

  it('creates api key via /api/v1/keys', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/keys' && req.method === 'POST') {
        let rawBody = '';
        req.on('data', (chunk) => { rawBody += chunk; });
        req.on('end', () => {
          const body = JSON.parse(rawBody || '{}');
          expect(body.name).toBe('metapi-e2e');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            code: 0,
            message: 'success',
            data: {
              id: 1,
              key: 'sk-created',
              name: body.name,
            },
          }));
        });
        return;
      }
      res.writeHead(404).end();
    });

    const created = await adapter.createApiToken(baseUrl, 'jwt-token', undefined, { name: 'metapi-e2e' });
    expect(created).toBe(true);
  });

  it('deletes api key by key value via /api/v1/keys/:id', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/keys?page=1&page_size=100') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              { id: 31, key: 'sk-delete-me', name: 'to-delete', status: 'active' },
            ],
          },
        }));
        return;
      }
      if (req.url === '/api/v1/keys/31' && req.method === 'DELETE') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { id: 31 },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const deleted = await adapter.deleteApiToken(baseUrl, 'jwt-token', 'sk-delete-me');
    expect(deleted).toBe(true);
  });

  it('normalizes announcements from /api/v1/announcements', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/announcements?page=1&page_size=100') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            items: [
              {
                id: 11,
                title: 'Maintenance',
                content: 'Window starts at 10:00',
                starts_at: '2026-03-20T10:00:00Z',
                ends_at: '2026-03-20T12:00:00Z',
                created_at: '2026-03-20T09:00:00Z',
                updated_at: '2026-03-20T09:30:00Z',
              },
              {
                id: 12,
                title: 'New model online',
                content: 'gpt-4.1 is available',
                read_at: '2026-03-20T12:05:00Z',
                created_at: '2026-03-20T12:00:00Z',
                updated_at: '2026-03-20T12:01:00Z',
              },
            ],
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const rows = await adapter.getSiteAnnouncements(baseUrl, 'jwt-token');

    expect(rows).toEqual([
      {
        sourceKey: 'announcement:11',
        title: 'Maintenance',
        content: 'Window starts at 10:00',
        level: 'info',
        startsAt: '2026-03-20T10:00:00Z',
        endsAt: '2026-03-20T12:00:00Z',
        upstreamCreatedAt: '2026-03-20T09:00:00Z',
        upstreamUpdatedAt: '2026-03-20T09:30:00Z',
        rawPayload: {
          id: 11,
          title: 'Maintenance',
          content: 'Window starts at 10:00',
          starts_at: '2026-03-20T10:00:00Z',
          ends_at: '2026-03-20T12:00:00Z',
          created_at: '2026-03-20T09:00:00Z',
          updated_at: '2026-03-20T09:30:00Z',
        },
      },
      {
        sourceKey: 'announcement:12',
        title: 'New model online',
        content: 'gpt-4.1 is available',
        level: 'info',
        upstreamCreatedAt: '2026-03-20T12:00:00Z',
        upstreamUpdatedAt: '2026-03-20T12:01:00Z',
        rawPayload: {
          id: 12,
          title: 'New model online',
          content: 'gpt-4.1 is available',
          read_at: '2026-03-20T12:05:00Z',
          created_at: '2026-03-20T12:00:00Z',
          updated_at: '2026-03-20T12:01:00Z',
        },
      },
    ]);
  });

  it('checks in through POST /api/v1/check-in and reports the reward', async () => {
    const seen: { method?: string; auth?: string; contentType?: string; body?: string } = {};
    await startServer((req, res) => {
      if (req.url === '/api/v1/check-in') {
        seen.method = req.method;
        seen.auth = req.headers.authorization;
        seen.contentType = req.headers['content-type'];
        const chunks: Buffer[] = [];
        req.on('data', (chunk) => chunks.push(chunk as Buffer));
        req.on('end', () => {
          seen.body = Buffer.concat(chunks).toString('utf8');
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            enabled: true,
            checked_in_today: true,
            current_streak: 11,
            today_reward: 388,
            already_checked_in: false,
            reward_amount: 388,
            balance_after: 7839.457977,
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const result = await adapter.checkin(baseUrl, 'jwt-token');

    expect(seen.method).toBe('POST');
    expect(seen.auth).toBe('Bearer jwt-token');
    // Sub2API stalls a POST that declares no body, so both must always be sent.
    expect(seen.contentType).toBe('application/json');
    expect(seen.body).toBe('{}');
    expect(result.success).toBe(true);
    expect(result.reward).toBe('388');
    expect(result.message).toContain('reward 388');
    expect(result.message).toContain('streak 11');
  });

  it('treats already_checked_in as an idempotent success without a reward', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/check-in') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            enabled: true,
            checked_in_today: true,
            already_checked_in: true,
            reward_amount: 388,
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const result = await adapter.checkin(baseUrl, 'jwt-token');

    expect(result.success).toBe(true);
    expect(result.message).toContain('already checked in');
    expect(result.reward).toBeUndefined();
  });

  it('reports check-in as unsupported when the site disables it', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/check-in') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          message: 'success',
          data: { enabled: false },
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const result = await adapter.checkin(baseUrl, 'jwt-token');

    expect(result.success).toBe(false);
    expect(result.message).toContain('not supported');
  });

  it('surfaces an expired session so the caller can refresh the managed token', async () => {
    await startServer((req, res) => {
      if (req.url === '/api/v1/check-in') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'INVALID_TOKEN', message: 'Invalid token' }));
        return;
      }
      res.writeHead(404).end();
    });

    await expect(adapter.checkin(baseUrl, 'expired-jwt')).rejects.toThrow();
  });

  describe('standalone daily claim compatibility', () => {
    const priorRequests = [
      'POST /api/v1/check-in',
      'GET /api/v1/redeem/checkin',
      'GET /api/checkin/status',
      'GET /api/v1/user/checkin',
    ];

    async function startClaimServer(
      handler: (req: IncomingMessage, res: ServerResponse) => void,
      unavailableStatus = 404,
    ) {
      const requests: string[] = [];
      await startServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        if (req.url?.startsWith('/claim/api/')) {
          expect(req.headers.authorization).toBe('Bearer jwt-token');
          handler(req, res);
          return;
        }
        res.writeHead(unavailableStatus).end('endpoint unavailable');
      });
      return requests;
    }

    function sendJson(res: ServerResponse, data: unknown, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    }

    it.each([404, 405, 501])('claims only the daily allowance after unavailable endpoints (%i)', async (statusCode) => {
      let claimed = false;
      let body = '';
      const requests = await startClaimServer((req, res) => {
        if (req.url === '/claim/api/status' && req.method === 'GET') {
          sendJson(res, { enabled: true, claimed_today: claimed, available: claimed ? 0 : 12.34 });
          return;
        }
        if (req.url === '/claim/api/daily' && req.method === 'POST') {
          expect(req.headers['content-type']).toBe('application/json');
          req.setEncoding('utf8');
          req.on('data', (chunk: string) => { body += chunk; });
          req.on('end', () => {
            claimed = true;
            sendJson(res, { amount: 7.5 });
          });
          return;
        }
        res.writeHead(404).end();
      }, statusCode);

      const result = await adapter.checkin(`${baseUrl}/`, 'Bearer jwt-token');

      expect(requests).toEqual([...priorRequests,
        'GET /claim/api/status', 'POST /claim/api/daily', 'GET /claim/api/status']);
      expect(body).toBe('{}');
      expect(result).toEqual({ success: true, message: 'check-in success, reward 7.5', reward: '7.5' });
    });

    it.each([
      { enabled: true, claimed_today: true, available: 10, success: true, message: 'already checked in today' },
      { enabled: true, claimed_today: false, available: 0, success: true, message: '余额已满，无需领取' },
      { enabled: true, claimed_today: false, available: 0.009, success: true, message: '余额已满，无需领取' },
      { enabled: false, claimed_today: false, available: 10, success: false, message: '每日领取已暂停' },
    ])('does not post for non-claimable status: $message ($available)', async ({ success, message, ...status }) => {
      const requests = await startClaimServer((_req, res) => sendJson(res, status));
      expect(await adapter.checkin(baseUrl, 'jwt-token')).toEqual({ success, message });
      expect(requests).toEqual([...priorRequests, 'GET /claim/api/status']);
    });

    it.each([401, 403, 429, 500])('preserves status HTTP %i without attempting a claim', async (status) => {
      const requests = await startClaimServer((_req, res) => sendJson(res, { error: 'upstream error' }, status));
      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow(`HTTP ${status}:`);
      expect(requests).toEqual([...priorRequests, 'GET /claim/api/status']);
    });

    it.each([
      { error: 'unavailable' },
      { enabled: true, claimed_today: false },
      { enabled: true, claimed_today: false, available: 'invalid' },
      { enabled: true, claimed_today: 'false', available: 10 },
    ])('rejects an invalid status before claiming: %j', async (status) => {
      const requests = await startClaimServer((_req, res) => sendJson(res, status));
      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow('Invalid check-in status');
      expect(requests).toEqual([...priorRequests, 'GET /claim/api/status']);
    });

    it.each([false, true])('confirms a concurrent HTTP 409 claim before treating it as success (%s)', async (confirmed) => {
      let attempted = false;
      const requests = await startClaimServer((req, res) => {
        if (req.method === 'POST') {
          attempted = true;
          sendJson(res, { error: 'conflict' }, 409);
          return;
        }
        sendJson(res, { enabled: true, claimed_today: attempted && confirmed, available: 10 });
      });
      const result = adapter.checkin(baseUrl, 'jwt-token');
      if (confirmed) {
        await expect(result).resolves.toEqual({ success: true, message: 'already checked in today' });
      } else {
        await expect(result).rejects.toThrow('HTTP 409:');
      }
      expect(requests).toEqual([...priorRequests,
        'GET /claim/api/status', 'POST /claim/api/daily', 'GET /claim/api/status']);
    });

    it('rejects a successful POST if status still says unclaimed', async () => {
      await startClaimServer((req, res) => sendJson(res, req.method === 'GET'
        ? { enabled: true, claimed_today: false, available: 10 }
        : { amount: 10 }));
      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow('Check-in was not confirmed');
    });

    it('does not count an error response as a successful claim', async () => {
      await startClaimServer((req, res) => sendJson(res, req.method === 'GET'
        ? { enabled: true, claimed_today: false, available: 10 }
        : { error: 'claim rejected' }));
      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow('Invalid check-in receipt');
    });

    it.each([401, 403, 429, 500])('preserves claim HTTP %i for authentication and retry handling', async (status) => {
      const requests = await startClaimServer((req, res) => {
        if (req.method === 'GET') {
          sendJson(res, { enabled: true, claimed_today: false, available: 10 });
        } else {
          sendJson(res, { error: 'upstream error' }, status);
        }
      });
      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow(`HTTP ${status}:`);
      expect(requests).toEqual([...priorRequests, 'GET /claim/api/status', 'POST /claim/api/daily']);
    });
  });

  describe('custom daily check-in compatibility', () => {
    it('checks status, claims, and verifies through the custom API endpoints', async () => {
      let canCheckin = true;
      const requests: string[] = [];
      await startServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        if (req.url === '/api/v1/check-in'
          || req.url === '/api/v1/redeem/checkin'
          || req.url === '/api/v1/user/checkin') {
          res.writeHead(404).end('not found');
          return;
        }
        if (req.url === '/api/checkin/status' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 0, data: { can_checkin: canCheckin, balance: 100 } }));
          return;
        }
        if (req.url === '/api/checkin' && req.method === 'POST') {
          canCheckin = false;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 0, data: { amount: 50 } }));
          return;
        }
        res.writeHead(404).end('not found');
      });

      const result = await adapter.checkin(baseUrl, 'jwt-token');

      expect(requests).toEqual([
        'POST /api/v1/check-in',
        'GET /api/v1/redeem/checkin',
        'GET /api/checkin/status',
        'POST /api/checkin',
        'GET /api/checkin/status',
      ]);
      expect(result.success).toBe(true);
      expect(result.reward).toBe('50');
      expect(result.message).toContain('reward 50');
    });

    it('does not post or count a reward when custom endpoint says already checked in', async () => {
      const requests: string[] = [];
      await startServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        if (req.url === '/api/v1/check-in'
          || req.url === '/api/v1/redeem/checkin'
          || req.url === '/api/v1/user/checkin') {
          res.writeHead(404).end('not found');
          return;
        }
        if (req.url === '/api/checkin/status') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 0, data: { can_checkin: false, balance: 150 } }));
          return;
        }
        res.writeHead(404).end('not found');
      });

      const result = await adapter.checkin(baseUrl, 'jwt-token');

      expect(requests).toEqual([
        'POST /api/v1/check-in',
        'GET /api/v1/redeem/checkin',
        'GET /api/checkin/status',
      ]);
      expect(result.success).toBe(true);
      expect(result.message).toBe('already checked in today');
      expect(result.reward).toBeUndefined();
    });
  });

  describe('redeem/checkin compatibility', () => {
    function sendData(res: ServerResponse, data: unknown) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, message: 'success', data }));
    }

    it('checks status before posting to the redeem endpoint and confirms afterward', async () => {
      let checkedIn = false;
      const requests: string[] = [];
      await startServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        if (req.url === '/api/v1/check-in') {
          res.writeHead(404).end('not found');
          return;
        }
        if (req.url !== '/api/v1/redeem/checkin') {
          res.writeHead(404).end('not found');
          return;
        }
        if (req.method === 'GET') {
          sendData(res, { checked_in: checkedIn, reward: 10 });
          return;
        }
        checkedIn = true;
        sendData(res, { checked_in: true, reward: 10 });
      });

      const result = await adapter.checkin(baseUrl, 'jwt-token');

      expect(requests).toEqual([
        'POST /api/v1/check-in',
        'GET /api/v1/redeem/checkin',
        'POST /api/v1/redeem/checkin',
        'GET /api/v1/redeem/checkin',
      ]);
      expect(result.success).toBe(true);
      expect(result.reward).toBe('10');
      expect(result.message).toContain('reward 10');
    });

    it('does not post or count a reward if redeem endpoint says already checked in', async () => {
      const requests: string[] = [];
      await startServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        if (req.url === '/api/v1/check-in') {
          res.writeHead(404).end('not found');
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/redeem/checkin') {
          sendData(res, { checked_in: true, reward: 10 });
          return;
        }
        res.writeHead(404).end('not found');
      });

      const result = await adapter.checkin(baseUrl, 'jwt-token');

      expect(requests).toEqual([
        'POST /api/v1/check-in',
        'GET /api/v1/redeem/checkin',
      ]);
      expect(result.success).toBe(true);
      expect(result.message).toBe('already checked in today');
      expect(result.reward).toBeUndefined();
    });
  });

  describe('user/checkin compatibility', () => {
    function sendData(res: ServerResponse, data: unknown) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, message: 'success', data }));
    }

    async function startCompatibilityServer(
      handler: (req: IncomingMessage, res: ServerResponse) => void,
      standardStatus = 404,
    ) {
      const requests: Array<{ method?: string; url?: string; auth?: string; ui?: string }> = [];
      await startServer((req, res) => {
        requests.push({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          ui: req.headers['x-user-ui-request'] as string | undefined,
        });
        if (req.url === '/api/v1/check-in') {
          res.writeHead(standardStatus, { 'Content-Type': 'text/plain' });
          res.end('endpoint unavailable');
          return;
        }
        if (req.url === '/api/v1/user/checkin') {
          handler(req, res);
          return;
        }
        res.writeHead(404).end();
      });
      return requests;
    }

    it.each([404, 405, 501])('falls back after HTTP %i and confirms the claimed reward', async (statusCode) => {
      let claimed = false;
      let body = '';
      const requests = await startCompatibilityServer((req, res) => {
        if (req.method === 'GET') {
          sendData(res, { enabled: true, claimed_today: claimed, amount: 300 });
          return;
        }
        req.setEncoding('utf8');
        req.on('data', (chunk: string) => { body += chunk; });
        req.on('end', () => {
          claimed = true;
          sendData(res, { amount: 300 });
        });
      }, statusCode);

      const result = await adapter.checkin(`${baseUrl}/`, 'Bearer jwt-token');

      expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
        'POST /api/v1/check-in',
        'GET /api/v1/redeem/checkin',
        'GET /api/checkin/status',
        'GET /api/v1/user/checkin',
        'POST /api/v1/user/checkin',
        'GET /api/v1/user/checkin',
      ]);
      expect(requests.every(({ auth }) => auth === 'Bearer jwt-token')).toBe(true);
      expect(requests.slice(3).every(({ ui }) => ui === '1')).toBe(true);
      expect(body).toBe('{}');
      expect(result.success).toBe(true);
      expect(result.reward).toBe('300');
      expect(result.message).toContain('reward 300');
    });

    it('skips an already claimed day without posting or counting its reward again', async () => {
      const requests = await startCompatibilityServer((_req, res) => {
        sendData(res, { enabled: true, claimed_today: true, amount: 300 });
      });

      const result = await adapter.checkin(baseUrl, 'jwt-token');

      expect(requests.map(({ method }) => method)).toEqual(['POST', 'GET', 'GET', 'GET']);
      expect(result.success).toBe(true);
      expect(result.message).toBe('already checked in today');
      expect(result.reward).toBeUndefined();
    });

    it('does not claim when the compatibility endpoint disables check-in', async () => {
      const requests = await startCompatibilityServer((_req, res) => {
        sendData(res, { enabled: false });
      });

      const result = await adapter.checkin(baseUrl, 'jwt-token');

      expect(requests.map(({ method }) => method)).toEqual(['POST', 'GET', 'GET', 'GET']);
      expect(result.success).toBe(false);
      expect(result.message).toContain('not supported');
    });

    it('treats CHECKIN_ALREADY_CLAIMED as an idempotent success after a concurrent claim', async () => {
      const requests = await startCompatibilityServer((req, res) => {
        if (req.method === 'GET') {
          sendData(res, { enabled: true, claimed_today: false, amount: 300 });
          return;
        }
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 409,
          message: 'already checked in today',
          reason: 'CHECKIN_ALREADY_CLAIMED',
        }));
      });

      const result = await adapter.checkin(baseUrl, 'jwt-token');

      expect(requests.map(({ method }) => method)).toEqual(['POST', 'GET', 'GET', 'GET', 'POST']);
      expect(result.success).toBe(true);
      expect(result.message).toBe('already checked in today');
      expect(result.reward).toBeUndefined();
    });

    it.each([401, 403, 429, 500])('preserves HTTP %i from the standard endpoint without falling back', async (statusCode) => {
      const requests = await startCompatibilityServer((_req, res) => {
        sendData(res, { enabled: true, claimed_today: true });
      }, statusCode);

      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow(`HTTP ${statusCode}:`);
      expect(requests).toHaveLength(1);
    });

    it.each([
      JSON.stringify({ code: 409, reason: 'OTHER_CONFLICT', message: 'conflict' }),
      'not a JSON response',
    ])('does not mask an unrelated HTTP 409: %s', async (body) => {
      await startCompatibilityServer((req, res) => {
        if (req.method === 'GET') {
          sendData(res, { enabled: true, claimed_today: false });
          return;
        }
        res.writeHead(409).end(body);
      });

      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow('HTTP 409:');
    });

    it('rejects an incompatible status schema before claiming', async () => {
      const requests = await startCompatibilityServer((_req, res) => {
        sendData(res, { reason: 'available', day: '2026-11-25' });
      });

      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow('Invalid check-in status');
      expect(requests).toHaveLength(4);
    });

    it('rejects a successful POST when the status still says unclaimed', async () => {
      const requests = await startCompatibilityServer((req, res) => {
        sendData(res, req.method === 'GET'
          ? { enabled: true, claimed_today: false, amount: 300 }
          : { amount: 300 });
      });

      await expect(adapter.checkin(baseUrl, 'jwt-token')).rejects.toThrow('Check-in was not confirmed');
      expect(requests).toHaveLength(6);
    });
  });
});
