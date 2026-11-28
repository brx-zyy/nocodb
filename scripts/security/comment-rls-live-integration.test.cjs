const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');

const scriptPath = path.join(__dirname, 'comment-rls-live-integration.cjs');
const marker = 'private-comment-fixture-7f3a91';

function runNode(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

async function runScenario({ leakComments = false, leakCount = false, denyComments = false } = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const token = req.headers['xc-token'];
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    if (url.pathname === '/api/v2/tables/table-fixture/records') {
      if (token === 'alice-token') return send(200, { list: [{ Id: 'row-secret' }] });
      if (token === 'bob-token') return send(200, { list: [] });
      return send(401, { msg: 'unauthorized' });
    }
    if (url.pathname === '/api/v2/meta/comments') {
      if (denyComments && token === 'bob-token') return send(403, { msg: 'forbidden' });
      if (token === 'alice-token') return send(200, { list: [{ comment: marker }] });
      if (token === 'bob-token') return send(200, { list: leakComments ? [{ comment: marker }] : [] });
      return send(401, { msg: 'unauthorized' });
    }
    if (url.pathname === '/api/v2/meta/comments/count') {
      if (denyComments && token === 'bob-token') return send(403, { msg: 'forbidden' });
      return send(200, leakCount && token === 'bob-token' ? [{ count: '1' }] : []);
    }
    return send(404, { msg: 'not found' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    return await runNode({
      ...process.env,
      NOCODB_EE_URL: `http://127.0.0.1:${address.port}`,
      NOCODB_ALICE_TOKEN: 'alice-token',
      NOCODB_BOB_TOKEN: 'bob-token',
      NOCODB_TABLE_ID: 'table-fixture',
      NOCODB_MODEL_ID: 'model-fixture',
      NOCODB_HIDDEN_ROW_ID: 'row-secret',
      NOCODB_COMMENT_MARKER: marker,
      NOCODB_ROW_PK_FIELD: 'Id',
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('accepts a secure live API response', async () => {
  const result = await runScenario();
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /live RLS API checks passed/);
});

test('detects comment-list disclosure', async () => {
  const result = await runScenario({ leakComments: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /VULNERABLE: Bob received Alice's private comment marker/);
});

test('detects comment-count disclosure', async () => {
  const result = await runScenario({ leakCount: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /VULNERABLE: Bob received a positive comment count/);
});

test('treats explicit authorization denial as secure', async () => {
  const result = await runScenario({ denyComments: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('rejects an invalid base URL before making requests', async () => {
  const result = await runNode({
    ...process.env,
    NOCODB_EE_URL: 'file:///tmp/not-http',
    NOCODB_ALICE_TOKEN: 'alice-token',
    NOCODB_BOB_TOKEN: 'bob-token',
    NOCODB_TABLE_ID: 'table-fixture',
    NOCODB_MODEL_ID: 'model-fixture',
    NOCODB_HIDDEN_ROW_ID: 'row-secret',
    NOCODB_COMMENT_MARKER: marker,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must use HTTP or HTTPS/);
});
