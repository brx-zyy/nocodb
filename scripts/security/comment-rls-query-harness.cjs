const fs = require('node:fs');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const commentSource = fs.readFileSync('packages/nocodb/src/models/Comment.ts', 'utf8');
const baseModelSource = fs.readFileSync('packages/nocodb/src/db/BaseModelSqlv2.ts', 'utf8');
const serviceSource = fs.readFileSync('packages/nocodb/src/services/comments.service.ts', 'utf8');

const listStart = commentSource.indexOf('public static async list(');
const listEnd = commentSource.indexOf('public static async insert(', listStart);
const listBody = commentSource.slice(listStart, listEnd);
const countStart = commentSource.indexOf('public static async commentsCount(');
const countEnd = commentSource.indexOf('public static async listByDoc(', countStart);
const countBody = commentSource.slice(countStart, countEnd);
const existStart = baseModelSource.indexOf('public async exist(');
const existEnd = baseModelSource.indexOf('// todo: add support for sortArrJson', existStart);
const existBody = baseModelSource.slice(existStart, existEnd);
const createStart = serviceSource.indexOf('async commentRow(');
const createEnd = serviceSource.indexOf('protected async resolveThreadRoot(', createStart);
const createBody = serviceSource.slice(createStart, createEnd);

assert.ok(listBody.includes(".where('base_id', context.base_id)"), 'comment list must remain base-scoped');
assert.ok(listBody.includes(".where('row_id', row_id)"), 'comment list must remain row-scoped');
assert.ok(!/getRlsConditions|resolveRlsConditions|rlsConditions/.test(listBody), 'comment list unexpectedly gained an RLS predicate');
assert.ok(countBody.includes(".where('base_id', context.base_id)"), 'comment count must remain base-scoped');
assert.ok(countBody.includes(".whereIn('row_id', args.ids)"), 'comment count must remain row-scoped');
assert.ok(!/getRlsConditions|resolveRlsConditions|rlsConditions/.test(countBody), 'comment count unexpectedly gained an RLS predicate');
assert.ok(existBody.includes('getRlsConditions()'), 'normal row existence check must apply RLS');
assert.ok(createBody.includes('baseModel.exist(param.body.row_id)'), 'comment creation must check row visibility');

const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL);
  CREATE TABLE comments (
    id INTEGER PRIMARY KEY,
    base_id TEXT NOT NULL,
    fk_model_id TEXT NOT NULL,
    row_id TEXT NOT NULL,
    comment TEXT NOT NULL,
    is_deleted INTEGER DEFAULT 0
  );
  INSERT INTO records VALUES ('row-alice', 'alice'), ('row-bob', 'bob');
  INSERT INTO comments (base_id, fk_model_id, row_id, comment)
    VALUES ('base-1', 'model-1', 'row-alice', 'confidential deal note');
`);

const baseId = 'base-1';
const modelId = 'model-1';
const targetRow = 'row-alice';

// Simulate the Enterprise policy: Bob may read only records he owns.
const visibleRecord = db.prepare(
  'SELECT id FROM records WHERE id = ? AND owner = ?',
).get(targetRow, 'bob');
assert.equal(visibleRecord, undefined, 'control: RLS should hide Alice row from Bob');

// Execute the same predicates present in Comment.list (base/model/row/deleted),
// deliberately without inventing an RLS clause absent from the implementation.
const leakedComments = db.prepare(`
  SELECT id, row_id, comment FROM comments
  WHERE row_id = ? AND base_id = ? AND fk_model_id = ?
    AND (is_deleted IS NULL OR is_deleted != 1)
`).all(targetRow, baseId, modelId);
assert.equal(leakedComments.length, 1);
assert.equal(leakedComments[0].comment, 'confidential deal note');

// Execute the same predicates present in Comment.commentsCount.
const leakedCount = db.prepare(`
  SELECT row_id, COUNT(id) AS count FROM comments
  WHERE row_id IN (?) AND base_id = ? AND fk_model_id = ?
    AND (is_deleted IS NULL OR is_deleted != 1)
  GROUP BY row_id
`).all(targetRow, baseId, modelId);
assert.equal(leakedCount.length, 1);
assert.equal(Number(leakedCount[0].count), 1);

console.log('PASS: Bob cannot read Alice row under simulated owner-based RLS.');
console.log('PASS: current comment-list query shape still returns Alice row comment.');
console.log('PASS: current comment-count query shape still returns a count for Alice row.');
console.log('PASS: comment creation checks BaseModelSqlv2.exist(), which applies RLS.');
console.log('');
console.log('RESULT: reproducible query-level authorization mismatch under simulated RLS.');
console.log('LIMITATION: this is a SQLite query-shape harness, not a live NocoDB Enterprise API test.');
console.log('A licensed RLS-enabled deployment is still required to confirm route/ACL behavior.');
db.close();
