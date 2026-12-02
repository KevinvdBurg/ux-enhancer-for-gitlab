/**
 * @param {{ approved?: boolean, approvedBy?: { nodes: Array<{ username: string }> }, approvalState?: { rules: Array<{ name: string, type: string, approvalsRequired: number, approved: boolean }> } }} mergeRequest
 * @returns {{ approved: boolean, given: number, required: number, missingRules: string[] }}
 */
export function approvalSummary(mergeRequest) {
    const rules = mergeRequest.approvalState?.rules || [];
    const general = rules.filter(rule => rule.type !== 'CODE_OWNER');

    return {
        approved: !!mergeRequest.approved,
        given: mergeRequest.approvedBy?.nodes.length || 0,
        required: Math.max(0, ...general.map(rule => rule.approvalsRequired)),
        missingRules: [...new Set(rules.filter(rule => rule.type === 'CODE_OWNER' && !rule.approved).map(rule => rule.name))],
    };
}

// GitLab Duo, and the users behind project and group access tokens
const BOT_USERNAME = /^GitLabDuo$|^(project|group)_\d+_bot(_|$)/i;

/**
 * Whether a comment author is a bot. GitLab only marks bots on reviewers, so the others are
 * recognised by GitLab's naming.
 *
 * @param {string} username
 * @param {Set<string>} reviewerBots Usernames of reviewers that GitLab marks as bot
 */
export function isBotUsername(username, reviewerBots) {
    return !!username && (reviewerBots.has(username) || BOT_USERNAME.test(username));
}

/**
 * @typedef {{ bot: string, kind: 'summary' | 'resolved' | 'open' | 'other', time: string, keep?: boolean }} ActivityEntry
 *   `bot` is the username of the bot that started the entry, or empty for people. A summary is a
 *   standalone bot comment nobody replied to. `keep` is set for entries that must stay visible.
 */

/**
 * Finds what bots left that is out of date: every review summary but the newest, since each
 * replaces the one before, and every resolved thread a bot started.
 *
 * @param {ActivityEntry[]} entries
 * @returns {Array<{ bot: string, latest: number, summaries: number[], resolved: number[] }>} Per bot,
 *   the index of its newest summary (-1 if none) and the indexes to fold
 */
export function staleBotEntries(entries) {
    const bots = [...new Set(entries.map(entry => entry.bot).filter(Boolean))];

    return bots.map((bot) => {
        const indexes = entries.map((entry, index) => index).filter(index => entries[index].bot === bot);
        const summaries = indexes.filter(index => entries[index].kind === 'summary');
        const latest = summaries.reduce((newest, index) => (newest === -1 || entries[index].time > entries[newest].time ? index : newest), -1);

        return {
            bot,
            latest,
            summaries: summaries.filter(index => index !== latest && !entries[index].keep),
            resolved: indexes.filter(index => entries[index].kind === 'resolved' && !entries[index].keep),
        };
    }).filter(group => group.summaries.length || group.resolved.length);
}
