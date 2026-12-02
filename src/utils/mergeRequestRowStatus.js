import {
    blockedReasons,
    contributorCategory,
} from './mergeRequestContributors.js';

const WAITING_ON_DEPENDENCY = 'Blocked by another merge request';
const UNRESOLVED_THREADS = 'Unresolved threads';

/**
 * Reads a merge request reference from a list row. Group lists show the full project path,
 * project lists only the iid.
 *
 * @param {string} text
 * @param {string} currentProjectPath
 * @returns {{ projectPath: string, iid: string } | null}
 */
export function parseReference(text, currentProjectPath) {
    const match = text.trim().match(/^([\w./-]*)!(\d+)$/);
    if (!match) {
        return null;
    }

    return {
        projectPath: match[1] || currentProjectPath,
        iid: match[2],
    };
}

/**
 * What a list row shows about an open merge request: its category, why it is blocked,
 * and why it is your turn, if it is.
 *
 * @param {Record<string, any>} mergeRequest
 * @param {string} username
 * @param {{ approvedByMe?: boolean, threadsWithReplies?: number, threadsAwaitingMe?: number }} [context]
 * @returns {{ category: import('./mergeRequestContributors.js').ContributorCategory | null, reasons: string[], yourTurn: string | null }}
 */
export function rowStatus(mergeRequest, username, context = {}) {
    if (mergeRequest.state !== 'opened') {
        return {
            category: null,
            reasons: [],
            yourTurn: null,
        };
    }

    const category = contributorCategory(mergeRequest);
    const reasons = category === 'blocked' ? blockedReasons(mergeRequest) : [];

    return {
        category,
        reasons,
        yourTurn: yourTurn(mergeRequest, username, category, reasons, context),
    };
}

/**
 * @param {Record<string, any>} mergeRequest
 * @param {string} username
 * @param {string} category
 * @param {string[]} reasons
 * @param {{ approvedByMe?: boolean, threadsWithReplies?: number, threadsAwaitingMe?: number }} context
 *   threadsWithReplies: your open threads where someone else answered last.
 *   threadsAwaitingMe: open threads where you did not answer last, when they were counted.
 * @returns {string | null}
 */
function yourTurn(mergeRequest, username, category, reasons, { approvedByMe, threadsWithReplies = 0, threadsAwaitingMe }) {
    if (!username) {
        return null;
    }

    const isAuthor = mergeRequest.author?.username === username;
    const isReviewer = (mergeRequest.reviewers || []).some((/** @type {{ username: string }} */ reviewer) => reviewer.username === username);

    // A reply to a remark you made in passing, or after you approved, rarely waits on you. The
    // thread badge still shows it.
    if (threadsWithReplies && (isAuthor || (isReviewer && approvedByMe === false))) {
        return threadsWithReplies === 1 ? '1 of your threads has a reply' : `${threadsWithReplies} of your threads have replies`;
    }

    if (isReviewer && !isAuthor && approvedByMe === false && category !== 'draft') {
        return 'Your review is requested';
    }

    if (isAuthor && category === 'ready') {
        return 'Ready for you to merge';
    }

    if (isAuthor && category === 'blocked') {
        // Waiting for another merge request to merge is not something you can do now
        // Threads you answered last wait on whoever started them
        const yours = reasons
            .filter(reason => reason !== WAITING_ON_DEPENDENCY && !(reason === UNRESOLVED_THREADS && threadsAwaitingMe === 0))
            .map(reason => (reason === UNRESOLVED_THREADS && threadsAwaitingMe ? `${threadsAwaitingMe} ${threadsAwaitingMe === 1 ? 'thread waits' : 'threads wait'} on your reply` : reason));
        if (yours.length) {
            return `Blocked: ${yours.join(', ')}`;
        }

        return reasons.length ? null : 'Blocked';
    }

    return null;
}

/**
 * @param {string} text GitLab's "1 of 12 checklist items completed"
 * @returns {string | null}
 */
export function shortTaskStatus(text) {
    const match = text.match(/(\d+) of (\d+)/);

    return match ? `${match[1]}/${match[2]}` : null;
}

// Short names for a blocked row's badge, by the reasons from blockedReasons
const BLOCKED_CHIPS = {
    'Blocked by another merge request': 'Waiting on MR',
    'Pipeline must succeed': 'Pipeline',
    'Merge conflicts': 'Conflicts',
    'Unresolved threads': 'Open threads',
    'Status checks must pass': 'Status checks',
    'Missing Jira issue': 'Jira issue',
    'Locked files': 'Locked files',
    'Locked paths': 'Locked paths',
    'Needs a rebase': 'Rebase',
    'Changes requested': 'Changes requested',
    'Security policy violations': 'Security policy',
    'Title does not match the required format': 'Title format',
};

/**
 * What the badge of a blocked row says: its first reason, and how many more there are.
 *
 * @param {string[]} reasons From blockedReasons
 */
export function blockedChip(reasons) {
    if (!reasons.length) {
        return 'Blocked';
    }

    const first = BLOCKED_CHIPS[/** @type {keyof typeof BLOCKED_CHIPS} */ (reasons[0])] || reasons[0];

    return reasons.length > 1 ? `${first} +${reasons.length - 1}` : first;
}
