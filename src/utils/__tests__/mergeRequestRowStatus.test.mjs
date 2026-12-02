import assert from 'node:assert/strict';
import test from 'node:test';
import {
    blockedChip,
    parseReference,
    rowStatus,
    shortTaskStatus,
} from '../mergeRequestRowStatus.js';

const me = 'kevin';

function mergeRequest(overrides = {}) {
    return {
        state: 'opened',
        draft: false,
        detailed_merge_status: 'not_approved',
        author: { username: 'tom' },
        reviewers: [],
        ...overrides,
    };
}

test('reads the project and iid from a list reference', () => {
    assert.deepEqual(parseReference(' !6218 ', 'group/project'), { projectPath: 'group/project', iid: '6218' });
    assert.deepEqual(parseReference('gitlab-org/auth/iam!996', 'groups/gitlab-org'), { projectPath: 'gitlab-org/auth/iam', iid: '996' });
    assert.equal(parseReference('#12', 'group/project'), null);
});

test('shows the category of open merge requests only', () => {
    assert.equal(rowStatus(mergeRequest({ detailed_merge_status: 'mergeable' }), me).category, 'ready');
    assert.equal(rowStatus(mergeRequest({ state: 'merged' }), me).category, null);
});

test('lists blocked reasons', () => {
    const status = rowStatus(mergeRequest({ detailed_merge_status: 'ci_must_pass', has_conflicts: true }), me);

    assert.equal(status.category, 'blocked');
    assert.deepEqual(status.reasons, ['Pipeline must succeed', 'Merge conflicts']);
});

test('asks for your review until you approve', () => {
    const requested = mergeRequest({ reviewers: [{ username: me }] });

    assert.equal(rowStatus(requested, me, { approvedByMe: false }).yourTurn, 'Your review is requested');
    assert.equal(rowStatus(requested, me, { approvedByMe: true }).yourTurn, null);
    assert.equal(rowStatus({ ...requested, draft: true }, me, { approvedByMe: false }).yourTurn, null);
});

test('tells authors when their merge request is ready or blocked', () => {
    assert.equal(rowStatus(mergeRequest({ author: { username: me }, detailed_merge_status: 'mergeable' }), me).yourTurn, 'Ready for you to merge');
    assert.equal(rowStatus(mergeRequest({ author: { username: me }, detailed_merge_status: 'conflict' }), me).yourTurn, 'Blocked: Merge conflicts');
    assert.equal(rowStatus(mergeRequest({ author: { username: me } }), me).yourTurn, null);
});

test('does not give authors a turn while their merge request waits on another one', () => {
    const status = rowStatus(mergeRequest({ author: { username: me }, detailed_merge_status: 'merge_request_blocked' }), me);

    assert.equal(status.category, 'blocked');
    assert.deepEqual(status.reasons, ['Blocked by another merge request']);
    assert.equal(status.yourTurn, null);
    assert.equal(rowStatus(mergeRequest({ author: { username: me }, detailed_merge_status: 'merge_request_blocked', has_conflicts: true }), me).yourTurn, 'Blocked: Merge conflicts');
});

test('puts replies to your threads first', () => {
    const status = rowStatus(mergeRequest({ reviewers: [{ username: me }] }), me, { approvedByMe: false, threadsWithReplies: 2 });

    assert.equal(status.yourTurn, '2 of your threads have replies');
});

test('shortens checklist progress', () => {
    assert.equal(shortTaskStatus(' 1 of 12 checklist items completed '), '1/12');
    assert.equal(shortTaskStatus('something else'), null);
});

test('names a blocked row by its first reason', () => {
    assert.equal(blockedChip(['Unresolved threads']), 'Open threads');
    assert.equal(blockedChip(['Pipeline must succeed', 'Unresolved threads', 'Merge conflicts']), 'Pipeline +2');
    assert.equal(blockedChip(['Something new']), 'Something new');
    assert.equal(blockedChip([]), 'Blocked');
});

test('leaves replies to your threads alone once you approved, or when you are not reviewing', () => {
    const reviewing = mergeRequest({ reviewers: [{ username: me }] });

    assert.equal(rowStatus(reviewing, me, { approvedByMe: true, threadsWithReplies: 1 }).yourTurn, null);
    assert.equal(rowStatus(mergeRequest(), me, { approvedByMe: false, threadsWithReplies: 1 }).yourTurn, null);
});

test('waits on the other side once the author answered every open thread', () => {
    const blocked = mergeRequest({ author: { username: me }, detailed_merge_status: 'not_approved', failed_checks: ['discussions_not_resolved'] });

    assert.equal(rowStatus(blocked, me, { threadsAwaitingMe: 1 }).yourTurn, 'Blocked: 1 thread waits on your reply');
    assert.equal(rowStatus(blocked, me, { threadsAwaitingMe: 2 }).yourTurn, 'Blocked: 2 threads wait on your reply');
    assert.equal(rowStatus(blocked, me, { threadsAwaitingMe: 0 }).yourTurn, null);
    // Until the threads are counted, the open threads still count as yours
    assert.equal(rowStatus(blocked, me).yourTurn, 'Blocked: Unresolved threads');
    assert.equal(rowStatus({ ...blocked, failed_checks: ['discussions_not_resolved', 'ci_must_pass'] }, me, { threadsAwaitingMe: 0 }).yourTurn, 'Blocked: Pipeline must succeed');
});
