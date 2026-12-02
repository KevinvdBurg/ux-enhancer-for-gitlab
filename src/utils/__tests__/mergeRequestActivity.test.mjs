import assert from 'node:assert/strict';
import test from 'node:test';
import {
    approvalSummary,
    isBotUsername,
    staleBotEntries,
} from '../mergeRequestActivity.js';

test('sums up approvals from the approval rules', () => {
    const rules = [
        { name: 'All Members', type: 'ANY_APPROVER', approvalsRequired: 2, approved: false, approvedBy: { nodes: [] } },
        { name: 'Platform', type: 'CODE_OWNER', approvalsRequired: 1, approved: false, approvedBy: { nodes: [] } },
        { name: '/docs/', type: 'CODE_OWNER', approvalsRequired: 0, approved: true, approvedBy: { nodes: [] } },
        { name: 'Platform', type: 'CODE_OWNER', approvalsRequired: 1, approved: false, approvedBy: { nodes: [] } },
    ];

    assert.deepEqual(approvalSummary({ approved: false, approvedBy: { nodes: [] }, approvalState: { rules } }), {
        approved: false,
        given: 0,
        required: 2,
        missingRules: ['Platform'],
    });
    assert.equal(approvalSummary({ approved: true, approvedBy: { nodes: [{ username: 'a' }, { username: 'b' }] }, approvalState: { rules: [] } }).given, 2);
});

test('recognises bots by name when GitLab does not mark them', () => {
    const reviewerBots = new Set(['review-bot']);

    assert.equal(isBotUsername('GitLabDuo', reviewerBots), true);
    assert.equal(isBotUsername('project_123_bot_4f2a', reviewerBots), true);
    assert.equal(isBotUsername('group_9_bot', reviewerBots), true);
    assert.equal(isBotUsername('review-bot', reviewerBots), true);
    assert.equal(isBotUsername('robot', reviewerBots), false);
    assert.equal(isBotUsername('K40530', reviewerBots), false);
    assert.equal(isBotUsername('', reviewerBots), false);
});

test('folds all but the newest bot summary, and resolved bot threads', () => {
    const entries = [
        { bot: 'GitLabDuo', kind: 'summary', time: '2026-11-13T13:27:00Z' },
        { bot: '', kind: 'other', time: '2026-11-13T13:00:00Z' },
        { bot: 'GitLabDuo', kind: 'summary', time: '2026-11-13T12:29:00Z' },
        { bot: 'GitLabDuo', kind: 'resolved', time: '2026-11-13T12:29:00Z' },
        { bot: 'GitLabDuo', kind: 'open', time: '2026-11-13T11:10:00Z' },
        { bot: 'GitLabDuo', kind: 'summary', time: '2026-11-13T11:05:00Z' },
    ];

    assert.deepEqual(staleBotEntries(entries), [{
        bot: 'GitLabDuo',
        latest: 0,
        summaries: [2, 5],
        resolved: [3],
    }]);
});

test('finds the newest summary by time, whatever the sort order', () => {
    const entries = [
        { bot: 'GitLabDuo', kind: 'summary', time: '2026-11-05T08:59:00Z' },
        { bot: 'GitLabDuo', kind: 'summary', time: '2026-11-13T13:27:00Z' },
    ];

    assert.deepEqual(staleBotEntries(entries)[0], { bot: 'GitLabDuo', latest: 1, summaries: [0], resolved: [] });
});

test('keeps entries that must stay visible, and skips bots with nothing to fold', () => {
    const entries = [
        { bot: 'GitLabDuo', kind: 'summary', time: '2026-11-13T13:27:00Z' },
        { bot: 'GitLabDuo', kind: 'summary', time: '2026-11-13T12:29:00Z', keep: true },
        { bot: 'GitLabDuo', kind: 'resolved', time: '2026-11-13T12:00:00Z', keep: true },
        { bot: 'danger-bot', kind: 'summary', time: '2026-11-13T12:00:00Z' },
    ];

    assert.deepEqual(staleBotEntries(entries), []);
});
