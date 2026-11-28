const assert = require('node:assert/strict');

const required = [
  'NOCODB_EE_URL',
  'NOCODB_ALICE_TOKEN',
  'NOCODB_BOB_TOKEN',
  'NOCODB_TABLE_ID',
  'NOCODB_MODEL_ID',
  'NOCODB_HIDDEN_ROW_ID',
  'NOCODB_COMMENT_MARKER',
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
const tableId = process.env.NOCODB_TABLE_ID;
const modelId = process.env.NOCODB_MODEL_ID;
const rowId = process.env.NOCODB_HIDDEN_ROW_ID;
const rowPkField = process.env.NOCODB_ROW_PK_FIELD || 'Id';
const marker = process.env.NOCODB_COMMENT_MARKER;

assert.ok(marker.length >= 8, 'NOCODB_COMMENT_MARKER must be a unique marker of at least 8 characters.');
assert.ok(rowPkField.trim(), 'NOCODB_ROW_PK_FIELD cannot be empty.');

const DENIED_STATUSES = new Set([401, 403, 404]);

async function api(path, token) {
  const response = await fetch(new URL(path, `${baseUrl}/`), {
    headers: {
      'xc-token': token,
      accept: 'application/json',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.text();
  return {
    status: response.status,
    body,
    denied: DENIED_STATUSES.has(response.status),
    ok: response.status >= 200 && response.status < 300,
  };
}

function parseJson(response, label) {
  try {
    return JSON.parse(response.body);
  } catch {
    throw new Error(`${label} returned non-JSON HTTP ${response.status}; check the endpoint and fixture configuration.`);
  }
}

function collectRows(value, rows = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectRows(item, rows);
    return rows;
  }
  if (!value || typeof value !== 'object') return rows;

  // NocoDB list responses commonly wrap records in "list"; recurse through
  // envelopes while collecting objects that look like records.
  if (Object.prototype.hasOwnProperty.call(value, rowPkField)) rows.push(value);
  for (const [key, item] of Object.entries(value)) {
    if (key !== 'pageInfo') collectRows(item, rows);
  }
  return rows;
}

function containsTargetRow(response) {
  if (!response.ok) return false;
  const json = parseJson(response, 'Records endpoint');
  return collectRows(json).some((row) => String(row[rowPkField]) === String(rowId));
}

function hasPositiveCount(value) {
  if (Array.isArray(value)) return value.some(hasPositiveCount);
  if (!value || typeof value !== 'object') return false;
  for (const [key, item] of Object.entries(value)) {
    if (['count', 'comments_count', 'commentsCount'].includes(key) && Number(item) > 0) {
      return true;
    }
    if (hasPositiveCount(item)) return true;
  }
  return false;
}

function assertRequestSucceededOrDenied(response, label) {
  assert.ok(
    response.ok || response.denied,
    `${label} returned unexpected HTTP ${response.status}; verify URL, token, and endpoint.`,
  );
}

(async () => {
  const rowQuery = new URLSearchParams({
    where: `(${rowPkField},eq,${rowId})`,
    limit: '5',
  });
  const rowPath = `/api/v2/tables/${encodeURIComponent(tableId)}/records?${rowQuery}`;
  const commentsQuery = new URLSearchParams({
    fk_model_id: modelId,
    row_id: rowId,
  });
  const commentsPath = `/api/v2/meta/comments?${commentsQuery}`;
  const countQuery = new URLSearchParams({
    fk_model_id: modelId,
    ids: rowId,
  });
  const countPath = `/api/v2/meta/comments/count?${countQuery}`;

  // Verify the target row and table/model identifiers with the owner token
  // before treating Bob's inability to read them as an RLS control.
  const aliceRow = await api(rowPath, process.env.NOCODB_ALICE_TOKEN);
  assert.ok(aliceRow.ok, `FIXTURE ERROR: Alice's records request returned HTTP ${aliceRow.status}.`);
  assert.ok(
    containsTargetRow(aliceRow),
    'FIXTURE ERROR: Alice cannot see the target row; check table ID, primary-key field, row ID, and token.',
  );
  console.log('PASS: Alice can read the target row; row/table fixture is valid.');

  // Control: Bob must not be able to read the target row via the ordinary API.
  const bobRow = await api(rowPath, process.env.NOCODB_BOB_TOKEN);
  assertRequestSucceededOrDenied(bobRow, 'Bob records request');
  assert.ok(
    bobRow.denied || !containsTargetRow(bobRow),
    'CONTROL FAILED: Bob can see the supposedly RLS-hidden row through the normal records API.',
  );
  console.log('PASS: Bob cannot read the target row through the normal records API.');

  // Fixture control: Alice must see the unique marker on the target row.
  const aliceComments = await api(commentsPath, process.env.NOCODB_ALICE_TOKEN);
  assert.ok(aliceComments.ok, `FIXTURE ERROR: Alice's comment request returned HTTP ${aliceComments.status}.`);
  assert.ok(
    aliceComments.body.includes(marker),
    'FIXTURE ERROR: Alice cannot see the expected comment marker; seed the comment on this row.',
  );
  console.log('PASS: Alice can see the seeded control comment.');

  // A 401/403/404 is a secure denial; a successful response must not contain
  // the marker. Unexpected statuses are treated as test/configuration errors.
  const bobComments = await api(commentsPath, process.env.NOCODB_BOB_TOKEN);
  assertRequestSucceededOrDenied(bobComments, 'Bob comments request');
  assert.ok(
    bobComments.denied || !bobComments.body.includes(marker),
    'VULNERABLE: Bob received Alice\'s private comment marker from the comments endpoint.',
  );
  console.log('PASS: comments endpoint did not disclose Alice\'s private comment marker.');

  const bobCount = await api(countPath, process.env.NOCODB_BOB_TOKEN);
  assertRequestSucceededOrDenied(bobCount, 'Bob comment-count request');
  if (!bobCount.denied) {
    const countJson = parseJson(bobCount, 'Comment-count endpoint');
    assert.ok(
      !hasPositiveCount(countJson),
      'VULNERABLE: Bob received a positive comment count for the RLS-hidden row.',
    );
  }
  console.log('PASS: comment-count endpoint did not disclose a positive count for the hidden row.');

  console.log('');
  console.log('RESULT: live RLS API checks passed; no comment or count disclosure observed.');
})().catch((error) => {
  // Never print request headers or token values. Error messages above contain
  // only status codes and static endpoint labels.
  console.error(error.stack || error);
  process.exitCode = 1;
});
