import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = JSON.parse(readFileSync(new URL('./telegram-bot-workflow.json', import.meta.url), 'utf8'));
const code = workflow.nodes.find((node) => node.name === '格式化结果').parameters.jsCode;
const format = new Function('$', code);
function render(payload) {
  return format((name) => {
    if (name === '预处理') return { first: () => ({ json: { chatId: 1, callbackQueryId: 'callback' } }) };
    if (name === '发起探测') return { first: () => ({ json: payload }) };
    throw new Error('inactive branch');
  }).map((item) => item.json.html);
}
const entry = (overrides = {}) => ({ accountId: 1, siteId: 1, status: 'refreshed', balance: 0, refreshedAt: '2026-08-21T00:00:00Z', reason: null, ...overrides });
const model = (overrides = {}) => ({ siteId: 1, siteName: 'A<&>', accountId: 1, modelName: 'gpt<&>', latencyMs: 10, balance: 999, ...overrides });
const completed = (accounts, available) => ({ status: 'completed', taskId: 'test', summary: { totalProbed: available.length, supported: available.length }, balanceRefresh: { accounts }, available });

test('uses the current task snapshot including zero, with HTML escaping', () => {
  const html = render(completed([entry()], [model()])).join('');
  assert.match(html, /\$0\.00<\/td>/);
  assert.doesNotMatch(html, /本次刷新|\/ 账号/);
  assert.doesNotMatch(html, /999/);
  assert.match(html, /A&lt;&amp;&gt;/);
  assert.match(html, /gpt&lt;&amp;&gt;/);
});

test('labels failed, skipped and non-task accounts as historical without losing models', () => {
  const html = render(completed([
    entry({ status: 'failed', balance: null }),
    entry({ accountId: 2, status: 'skipped', balance: null }),
  ], [model(), model({ accountId: 2, modelName: 'skip-model', balance: 12 }), model({ accountId: 3, modelName: 'old-model', balance: 15 })])).join('');
  assert.match(html, /1 个站点余额未刷新/);
  assert.doesNotMatch(html, /账号|历史金额/);
  assert.match(html, /\$999\.00（未刷新）/);
  assert.match(html, /\$12\.00（未刷新）/);
  assert.match(html, /\$15\.00（未刷新）/);
  assert.match(html, /skip-model/);
  assert.match(html, /old-model/);
});

test('labels a fallback balance source and counts keys skipped by live discovery', () => {
  const payload = completed([entry({ accountId: 2 })], [model({
    balanceSourceAccountId: 2, balanceSourceAccountUsername: 'wallet<&>',
  })]);
  const html = render({ ...payload, skippedKeys: [{ siteName: 'A', tokenName: 'slow<&>', message: '获取模型列表超时' }] }).join('');
  assert.match(html, /\$0\.00（来源：wallet&lt;&amp;&gt;）/);
  assert.match(html, /1 个 Key 未获取到模型，本次已跳过/);
  assert.match(html, /A \/ slow&lt;&amp;&gt;（获取模型列表超时）/);
});

test('reports key failure reasons when every selected key was skipped', () => {
  const html = render({
    ...completed([], []),
    skippedSites: [{ siteId: 1, code: 'credential_invalid' }],
    skippedKeys: [{ siteName: 'A', tokenName: '', message: '上游拒绝了此凭据' }],
  }).join('');
  assert.match(html, /A \/ 主 Key（上游拒绝了此凭据）/);
  assert.match(html, /1 个站点已跳过/);
  assert.match(html, /没有可用模型/);
});

test('warns about balance failures before the no-supported-model return', () => {
  const html = render(completed([entry({ status: 'failed', balance: null })], [])).join('');
  assert.match(html, /余额未刷新/);
  assert.doesNotMatch(html, /历史金额/);
  assert.match(html, /没有可用模型/);
  assert.match(render(completed([], [])).join(''), /余额未刷新/);
});

test('keeps account balance labels on later pages and separates same-name sites', () => {
  const accounts = [];
  const models = [];
  for (let i = 1; i <= 30; i++) {
    accounts.push(entry({ accountId: i, siteId: i, status: i === 1 ? 'refreshed' : 'failed' }));
    models.push(model({ accountId: i, siteId: i, modelName: 'gpt-'.repeat(35) + i, balance: i }));
  }
  const pages = render(completed(accounts, models));
  assert.ok(pages.length > 1);
  assert.match(pages[0], /29 个站点余额未刷新/);
  assert.match(pages.at(-1), /（未刷新）/);
  assert.doesNotMatch(pages.join(''), /账号/);
});

test('preserves asynchronous start feedback', () => {
  const html = render({ status: 'running', taskId: 'task<&>' }).join('');
  assert.match(html, /探测已启动/);
  assert.match(html, /task&lt;&amp;&gt;/);
  assert.doesNotMatch(html, /探测完成/);
});
