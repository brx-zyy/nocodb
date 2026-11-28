const assert = require('node:assert/strict');

const required = [
  'NOCODB_EE_URL',
  'NOCODB_ALICE_TOKEN',
  'NOCODB_BOB_TOKEN',
  'NOCODB_HIDDEN_TABLE_ID',
  'NOCODB_HIDDEN_MODEL_ID',
  'NOCODB_HIDDEN_TABLE_ROW_ID',
  'NOCODB_HIDDEN_TABLE_COMMENT_MARKER',
];
for (const name of required) {
  assert.ok(process.env[name]?.trim(), `Missing required GitHub secret/variable: ${name}`);
}

const parsedBaseUrl = new URL(process.env.NOCODB_EE_URL);
assert.ok(['http:', 'https:'].includes(parsedBaseUrl.protocol), 'NOCODB_EE_URL must use HTTP or HTTPS.');
assert.equal(parsedBaseUrl.search, '', 'NOCODB_EE_URL must not contain a query string.');
assert.equal(parsedBaseUrl.hash, '', 'NOCODB_EE_URL must not contain a URL fragment.');

const normalizedUrl = parsedBaseUrl.toString();
const baseUrl = normalizedUrl.endsWith('/') ? normalizedUrl.slice(0, -1) : normalizedUrl;
const tableId = process.env.NOCODB_HIDDEN_TABLE_ID;
const modelId = process.env.NOCODB_HIDDEN_MODEL_ID;
const rowId = process.env.NOCODB_HIDDEN_TABLE_ROW_ID;
const marker = process.env.NOCODB_HIDDEN_TABLE_COMMENT_MARKER;
const rowPkField = process.env.NOCODB_ROW_PK_FIELD || 'Id';
assert.ok(marker.length >= 8, 'NOCODB_HIDDEN_TABLE_COMMENT_MARKER must be at least 8 characters.');
assert.ok(rowPkField.trim(), 'NOCODB_ROW_PK_FIELD cannot be empty.');

const DENIED = new Set([401, 403, 404]);
async function api(path, token) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { 'xc-token': token, accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, body: await response.text(), ok: response.ok, denied: DENIED.has(response.status) };
}
function rowsIn(value, rows = []) {
  if (Array.isArray(value)) {
    for (const item of value) rowsIn(item, rows);
  } else if (value && typeof value === 'object') {
    if (Object.hasOwn(value, rowPkField)) rows.push(value);
    for (const [key, item] of Object.entries(value)) if (key !== 'pageInfo') rowsIn(item, rows);
  }
  return rows;
}
function hasPositiveCount(value) {
  if (Array.isArray(value)) return value.some(hasPositiveCount);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) =>
    (['count', 'comments_count', 'commentsCount'].includes(key) && Number(item) > 0) ||
    hasPositiveCount(item));
}
function assertExpectedStatus(response, label) {
  assert.ok(response.ok || response.denied, `${label} returned unexpected HTTP ${response.status}.`);
}
function parse(response, label) {
  try { return JSON.parse(response.body); }
  catch { throw new Error(`${label} returned non-JSON HTTP ${response.status}.`); }
}

(async () => {
  const rowQuery = new URLSearchParams({ where: `(${rowPkField},eq,${rowId})`, limit: '5' });
  const rowPath = `/api/v2/tables/${encodeURIComponent(tableId)}/records?${rowQuery}`;
  const commentsQuery = new URLSearchParams({ fk_model_id: modelId, row_id: rowId });
  const commentsPath = `/api/v2/meta/comments?${commentsQuery}`;
  const countQuery = new URLSearchParams({ fk_model_id: modelId, ids: rowId });
  const countPath = `/api/v2/meta/comments/count?${countQuery}`;

  const aliceRow = await api(rowPath, process.env.NOCODB_ALICE_TOKEN);
  assert.ok(aliceRow.ok, `FIXTURE ERROR: Alice table-record request returned HTTP ${aliceRow.status}.`);
  assert.ok(rowsIn(parse(aliceRow, 'Alice table-record request')).some(row => String(row[rowPkField]) === String(rowId)),
    'FIXTURE ERROR: Alice cannot see the target row; check table/model/row IDs and permissions.');
  console.log('PASS: Alice can access the table and target row.');

  const bobRow = await api(rowPath, process.env.NOCODB_BOB_TOKEN);
  assertExpectedStatus(bobRow, 'Bob table-record request');
  assert.ok(bobRow.denied || !rowsIn(bobRow.ok ? parse(bobRow, 'Bob table-record request') : {}).some(
    row => String(row[rowPkField]) === String(rowId)),
  'CONTROL FAILED: Bob can access the supposedly hidden table row.');
  console.log('PASS: Bob cannot access the target row through the ordinary table API.');

  const aliceComments = await api(commentsPath, process.env.NOCODB_ALICE_TOKEN);
  assert.ok(aliceComments.ok, `FIXTURE ERROR: Alice comments request returned HTTP ${aliceComments.status}.`);
  assert.ok(aliceComments.body.includes(marker), 'FIXTURE ERROR: Alice cannot see the seeded table-hidden comment marker.');
  console.log('PASS: Alice can see the seeded comment on the hidden-table fixture.');

  const bobComments = await api(commentsPath, process.env.NOCODB_BOB_TOKEN);
  assertExpectedStatus(bobComments, 'Bob comments request');
  assert.ok(bobComments.denied || !bobComments.body.includes(marker),
    'VULNERABLE: Bob received a comment marker for a table he cannot access.');
  console.log('PASS: comments endpoint did not disclose the hidden-table comment.');

  const bobCount = await api(countPath, process.env.NOCODB_BOB_TOKEN);
  assertExpectedStatus(bobCount, 'Bob comment-count request');
  assert.ok(bobCount.denied || !hasPositiveCount(parse(bobCount, 'Bob comment-count request')),
    'VULNERABLE: Bob received a positive comment count for a table he cannot access.');
  console.log('PASS: comment-count endpoint did not disclose a positive count.');
  console.log('RESULT: hidden-table visibility checks passed; no comment or count disclosure observed.');
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
