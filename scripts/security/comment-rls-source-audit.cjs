const fs = require('node:fs');

const commentModel = fs.readFileSync('packages/nocodb/src/models/Comment.ts', 'utf8');
const commentService = fs.readFileSync('packages/nocodb/src/services/comments.service.ts', 'utf8');
const baseModel = fs.readFileSync('packages/nocodb/src/db/BaseModelSqlv2.ts', 'utf8');

function methodBody(source, signature, nextSignature) {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`Missing method: ${signature}`);
  const end = source.indexOf(nextSignature, start + signature.length);
  return source.slice(start, end < 0 ? source.length : end);
}

const list = methodBody(
  commentModel,
  'public static async list(',
  'public static async insert(',
);
const count = methodBody(
  commentModel,
  'public static async commentsCount(',
  'public static async',
);
const exist = methodBody(
  baseModel,
  'async exist(',
  'async ',
);
const createComment = methodBody(
  commentService,
  'async commentRow(',
  'async commentList(',
);

const checks = {
  commentListScopedToBase: /where\\('base_id',\\s*context\\.base_id\\)/.test(list),
  commentListHasNoRlsPredicate: !/getRlsConditions|resolveRlsConditions|rlsConditions/.test(list),
  countScopedToBase: /where\\('base_id',\\s*context\\.base_id\\)/.test(count),
  countHasNoRlsPredicate: !/getRlsConditions|resolveRlsConditions|rlsConditions/.test(count),
  normalRecordExistUsesRls: /getRlsConditions/.test(exist),
  commentCreationChecksRecordExistence: /baseModel\\.exist\\(param\\.body\\.row_id\\)/.test(createComment),
};

for (const [name, passed] of Object.entries(checks)) {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
}

if (Object.values(checks).some((passed) => !passed)) {
  console.error('Source shape changed; manually re-audit before drawing a conclusion.');
  process.exit(1);
}

console.log('');
console.log('SOURCE-LEVEL CANDIDATE: comment list/count do not visibly apply the row RLS predicate,');
console.log('while the normal record existence check does. This is NOT runtime proof.');
console.log('Community Edition has no-op RLS; a licensed RLS-enabled runtime is required.');
