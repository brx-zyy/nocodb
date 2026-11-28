const fs = require('node:fs');

const commentModel = fs.readFileSync('packages/nocodb/src/models/Comment.ts', 'utf8');
const commentService = fs.readFileSync('packages/nocodb/src/services/comments.service.ts', 'utf8');
const baseModel = fs.readFileSync('packages/nocodb/src/db/BaseModelSqlv2.ts', 'utf8');
const commentsController = fs.readFileSync('packages/nocodb/src/controllers/comments.controller.ts', 'utf8');
const extractIds = fs.readFileSync('packages/nocodb/src/middlewares/extract-ids/extract-ids.middleware.ts', 'utf8');
const aclMiddleware = fs.readFileSync('packages/nocodb/src/middlewares/extract-ids/extract-ids.middleware.ts', 'utf8');
const acl = fs.readFileSync('packages/nocodb/src/utils/acl.ts', 'utf8');

function methodBody(source, signature, nextSignature) {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`Missing method: ${signature}`);
  const end = source.indexOf(nextSignature, start + signature.length);
  return source.slice(start, end < 0 ? source.length : end);
}

const list = methodBody(commentModel, 'public static async list(', 'public static async insert(');
const count = methodBody(commentModel, 'public static async commentsCount(', 'public static async');
const exist = methodBody(baseModel, 'async exist(', 'async ');
const createComment = methodBody(commentService, 'async commentRow(', 'async commentList(');


const deleteComment = methodBody(commentService, 'async commentDelete(', 'async commentList(');
const updateComment = methodBody(commentService, 'async commentUpdate(', '  }\n}');
const commentGet = methodBody(commentModel, 'public static async get(', 'public static async listByModel(');
const viewerStart = acl.indexOf('[ProjectRoles.VIEWER]', acl.indexOf('// ── Base roles'));
const commenterStart = acl.indexOf('[ProjectRoles.COMMENTER]', viewerStart);
if (viewerStart < 0 || commenterStart < 0) {
  throw new Error('Could not locate base Viewer role permissions.');
}
const viewerRole = acl.slice(viewerStart, commenterStart);
const commenterRole = acl.slice(commenterStart, acl.indexOf('[ProjectRoles.EDITOR]', commenterStart));

const checks = {
  commentListScopedToBase: list.includes(".where('base_id', context.base_id)"),
  commentListScopedToRow: list.includes(".where('row_id', row_id)"),
  commentListHasNoRlsPredicate: !/getRlsConditions|resolveRlsConditions|rlsConditions/.test(list),
  countScopedToBase: count.includes(".where('base_id', context.base_id)"),
  countScopedToRows: count.includes(".whereIn('row_id', args.ids)"),
  countHasNoRlsPredicate: !/getRlsConditions|resolveRlsConditions|rlsConditions/.test(count),
  normalRecordExistUsesRls: /getRlsConditions/.test(exist),
  commentCreationChecksRecordExistence: createComment.includes('baseModel.exist(param.body.row_id)'),
  commentsListAndCountHaveAclDecorators:
    commentsController.includes("@Acl('commentList')") &&
    commentsController.includes("@Acl('commentCount')"),
  viewerRoleCanReadCommentsAndCounts:
    viewerRole.includes('commentList: true') && viewerRole.includes('commentCount: true'),

  // The comment GET routes resolve fk_model_id to a model and set that model as
  // tableIdToCheck. AclMiddleware then enforces per-role table visibility.
  commentReadRoutesResolveModelForVisibility:
    extractIds.includes("req.route.path === auditReadPath") &&
    extractIds.includes("req.query?.fk_model_id") &&
    extractIds.includes('tableIdToCheck = model.id'),
  aclConsumesResolvedTableVisibilityId:
    aclMiddleware.includes('req.context?.ncTableId') &&
    aclMiddleware.includes('hasModelRoleVisibilityAccess(req.context, req.context.ncTableId, roles'),
  commentDeleteUsesBaseScopedCommentLookup: deleteComment.includes('Comment.get(context, param.commentId)'),
  commentDeleteHasNoRlsRowRecheck: !/baseModel\\.exist|getRlsConditions|resolveRlsConditions/.test(deleteComment),
  commentUpdateUsesBaseScopedCommentLookup: updateComment.includes('Comment.get(context, param.commentId)'),
  commentUpdateHasNoRlsRowRecheck: !/baseModel\\.exist|getRlsConditions|resolveRlsConditions/.test(updateComment),
  commentGetIsScopedToCurrentBase: commentGet.includes('context.base_id'),
  commenterCanUpdateAndDeleteOwnComments:
    commenterRole.includes('commentUpdate: true') &&
    commenterRole.includes('commentDelete: true'),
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
console.log('MUTATION CANDIDATE: comment edit/delete appear to authorize by comment authorship');
console.log('and base-scoped comment ID only; they do not visibly re-check parent-row RLS.');
console.log('This may permit an author to edit/delete their own comment after row access is revoked.');
console.log('A licensed RLS-enabled runtime test with a deliberately hidden-row comment is required.');
console.log('TABLE VISIBILITY CHECK: the comment GET routes resolve fk_model_id to a model,');
console.log('then AclMiddleware applies the per-role table visibility check. The earlier');
console.log('static suspicion that fk_model_id bypassed hidden-table checks was incorrect.');
