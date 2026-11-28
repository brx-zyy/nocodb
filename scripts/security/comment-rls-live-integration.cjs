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
  assert.ok(process.env[name], `Missing required GitHub secret/variable: ${name}`);
}

const baseUrl = process.env.NOCODB_EE_URL.replace(/\/+$/, '');
const tableId = encodeURIComponent(process.env.NOCODB_TABLE_ID);
const modelId = encodeURIComponent(process.env.NOCODB_MODEL_ID);
const rowId = process.env.NOCODB_HIDDEN_ROW_ID;
const marker = process.env.NOCODB_COMMENT_MARKER;

async function api(path, token) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: {
      'xc-token': token,
      accept: 'application/json',
    },
    redirect: 'manual',
  });
  const body = await response.text();
  assert.ok(
    response.status >= 200 && response.status < 300,
    `HTTP ${response.status} for ${path}: ${body.slice(0, 500)}`,
  );
  return { status: response.status, body };
}

function hasPositiveCountForTarget(value, target, parentHasTarget = false) {
  if (Array.isArray(value)) {
    return value.some((item) => hasPositiveCountForTarget(item, target, parentHasTarget));
  }
  if (!value || typeof value !== 'object') return false;

  const targetHere = parentHasTarget || Object.entries(value).some(
    ([key, item]) =>
      ['row_id', 'rowId', 'id'].includes(key) && String(item) === String(target),
  );
  if (targetHere) {
    for (const [key, item] of Object.entries(value)) {
      if (['count', 'comments_count', 'commentsCount'].includes(key) && Number(item) > 0) {
        return true;
      }
    }
  }
  return Object.values(value).some((item) =>
    hasPositiveCountForTarget(item, target, targetHere),
  );
}

(async () => {
  // Control: Bob's normal table-record API must not return the hidden row.
  const rowPath =
    `/api/v2/tables/${tableId}/records?where=${encodeURIComponent(`(Id,eq,${rowId})`)}`;
  const rowResponse = await api(rowPath, process.env.NOCODB_BOB_TOKEN);
  assert.ok(
    !rowResponse.body.includes(rowId),
    'CONTROL FAILED: Bob can see the supposedly RLS-hidden row through the normal records API.',
  );
  console.log('PASS: Bob cannot read the target row through the normal records API.');

  // Fixture control: Alice must be able to see the marker on her own row.
  const commentsPath =
    `/api/v2/meta/comments?fk_model_id=${modelId}&row_id=${encodeURIComponent(rowId)}`;
  const aliceCommentsResponse = await api(commentsPath, process.env.NOCODB_ALICE_TOKEN);
  assert.ok(
    aliceCommentsResponse.body.includes(marker),
    'FIXTURE ERROR: Alice cannot see the expected comment marker; seed the comment and verify the fixture IDs.',
  );
  console.log('PASS: Alice can see the seeded control comment.');

  // Test: the comment list must not disclose Alice's known comment marker.
  const commentsResponse = await api(commentsPath, process.env.NOCODB_BOB_TOKEN);
  assert.ok(
    !commentsResponse.body.includes(marker),
    'VULNERABLE: Bob received Alice\'s private comment marker from the comments endpoint.',
  );
  console.log('PASS: comments endpoint did not return Alice\'s private comment marker.');

  // Test: count endpoint must not disclose a positive count for the hidden row.
  const countPath =
    `/api/v2/meta/comments/count?fk_model_id=${modelId}&ids=${encodeURIComponent(rowId)}`;
  const countResponse = await api(countPath, process.env.NOCODB_BOB_TOKEN);
  let countJson;
  try {
    countJson = JSON.parse(countResponse.body);
  } catch {
    throw new Error(`Count endpoint did not return JSON: ${countResponse.body.slice(0, 500)}`);
  }
  assert.ok(
    !hasPositiveCountForTarget(countJson, rowId),
    'VULNERABLE: Bob received a positive comment count for the RLS-hidden row.',
  );
  console.log('PASS: comment-count endpoint did not disclose a positive count for the hidden row.');
  console.log('');
  console.log('RESULT: live RLS API checks passed; no comment or count disclosure observed.');
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
