import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const file = process.argv[2] || 'integrations/telegram-bot-workflow.json';
const workflow = JSON.parse(readFileSync(file, 'utf8'));
const chatId = 493325033;

async function runNode(name, { input = {}, nodes = {}, store = {} } = {}) {
  const code = workflow.nodes.find((node) => node.name === name)?.parameters.jsCode;
  assert.equal(typeof code, 'string', `Missing code node: ${name}`);
  const $input = { first: () => ({ json: input }), all: () => [{ json: input }] };
  const $ = (nodeName) => {
    assert.ok(nodeName in nodes, `Node '${nodeName}' has not executed`);
    return { first: () => ({ json: nodes[nodeName] }) };
  };
  const fn = new Function('$input', '$', '$getWorkflowStaticData', `return (async () => {${code}})()`);
  const workflowStore = store ?? {};
  workflowStore.sites ??= {};
  workflowStore.cachedAt ??= {};
  return (await fn($input, $, () => workflowStore))[0].json;
}

function siteSlots(panel) {
  return Array.from({ length: 30 }, (_, index) => ({
    text: panel[`slot${index}text`],
    data: panel[`slot${index}data`],
  })).filter((slot) => slot.text);
}

const sites = [
  { siteId: 8, siteName: 'KAPI[国模]', modelCount: 7 },
  { siteId: 10, siteName: '魔方公益站', modelCount: 3 },
];

for (const command of ['/target', '/targets', '/TARGETS']) {
  const request = await runNode('预处理', { input: {
    message: { chat: { id: chatId }, from: { id: chatId }, text: command },
  } });
  assert.equal(request.action, 'fetch');
  assert.equal(request.force, true);
  const checked = await runNode('缓存判断', {
    nodes: { 预处理: request },
    store: { sites: { [chatId]: sites }, cachedAt: { [chatId]: 1 } },
  });
  assert.equal(checked.action, 'need-api', `${command} must refresh cached scope`);
}
console.log('PASS: target commands always fetch the current connection scope');

for (const command of ['/Probe', '/probe all', '/probe 8,10']) {
  const request = await runNode('预处理', { input: {
    message: { chat: { id: chatId }, from: { id: chatId }, text: command },
  } });
  assert.equal(request.action, 'probe');
  assert.deepEqual(request.siteIds, command.endsWith('8,10') ? [8, 10] : 'all');
}
console.log('PASS: probe commands delegate all or explicit scope to the server');

const refreshed = await runNode('准备面板', { input: {
  chatId, messageId: 77, callbackQueryId: 'cb1', ackText: '已刷新', apiSites: sites,
  sites: [{ siteId: 10, siteName: '魔方公益站', on: true }, { siteId: 99, siteName: '旧站点', on: true }],
} });
assert.deepEqual(siteSlots(refreshed).map((slot) => slot.data), ['t:8:KAPI[国模]', 't:10:魔方公益站']);
assert.ok(siteSlots(refreshed)[1].text.startsWith('✅'));
assert.ok(siteSlots(refreshed)[0].text.startsWith('▫️'));
assert.equal(refreshed.messageId, 77);
assert.equal(refreshed.queryId, 'cb1');
assert.equal(refreshed.slot32data, 'refresh');
assert.ok(!refreshed.text.includes('旧站点'));
console.log('PASS: refreshed panel preserves valid selection and removes old sites');

const clicked = await runNode('预处理', { input: { callback_query: {
  id: 'cb2', from: { id: chatId }, data: 't:8:KAPI[国模]',
  message: { chat: { id: chatId }, message_id: 77, reply_markup: { inline_keyboard: [[
    { text: '▫️KAPI', callback_data: 't:8:KAPI[国模]' },
    { text: '✅魔方公益站', callback_data: 't:10:魔方公益站' },
  ]] } },
} } });
const clickedPanel = await runNode('准备面板', { input: clicked });
assert.equal(siteSlots(clickedPanel).length, 2);
assert.ok(siteSlots(clickedPanel).every((slot) => slot.text.startsWith('✅')));
assert.ok(clickedPanel.text.includes('已选 2 个'));
console.log('PASS: button selections remain independent of the list cache');

for (const data of [{ success: false, message: 'timeout' }, { success: true, sites: [] }]) {
  const store = { sites: { [chatId]: sites } };
  const cached = await runNode('缓存站点列表', {
    input: data, nodes: { 缓存判断: { chatId, messageId: 77 } }, store,
  });
  assert.deepEqual(cached.apiSites, []);
  assert.deepEqual(store.sites[chatId], []);
  assert.equal(cached.fetchFailed, data.success ? null : 'timeout');
  const panel = await runNode('准备面板', { input: cached });
  assert.equal(siteSlots(panel).length, 0);
  assert.equal(panel.slot32data, 'refresh');
  if (!data.success) assert.ok(panel.text.includes('timeout'));
}
console.log('PASS: failed or empty current scope never restores stale cached sites');

const store = { sites: { [chatId]: [{ siteId: 99, siteName: '旧站点' }] } };
const cached = await runNode('缓存站点列表', {
  input: { success: true, sites }, nodes: { 缓存判断: { chatId } }, store,
});
assert.deepEqual(cached.apiSites, sites);
assert.deepEqual(store.sites[chatId], sites);
console.log('PASS: successful refresh replaces the cached site set');
