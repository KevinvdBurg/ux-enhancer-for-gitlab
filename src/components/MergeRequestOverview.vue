<template>
    <teleport
        v-if="isPanelEnabled && panelElement && mergeRequest"
        :to="panelElement"
    >
        <MergeReadinessPanel
            :checklist="checklist"
            :failed-jobs="failedJobs"
            :me="gitlabUsername"
            :merge-checks="mergeChecks"
            :merge-request="mergeRequest"
            :new-entries="newEntries"
            :open-threads="openThreads"
            :reports="reports"
            :review-state="reviewState"
            :since-review="sinceReview"
        />
    </teleport>
</template>

<script
    lang="ts"
    setup
>
    import {
        useIntervalFn,
        useLocalStorage,
    } from '@vueuse/core';
    import { debounce } from 'lodash-es';
    import { storeToRefs } from 'pinia';
    import {
        computed,
        onBeforeUnmount,
        onMounted,
        type Ref,
        ref,
        shallowRef,
        watch,
    } from 'vue';
    import {
        type FailedJob,
        type MergeCheck,
        fetchFailedJobs,
        fetchMergeChecks,
        fetchMergeRequestApprovals,
        fetchMergeRequestVersions,
        type MergeRequestApprovals,
        type MergeRequestVersion,
    } from '../apis/mergeRequest';
    import { useMitt } from '../composables/useMitt';
    import { useWatchedElement } from '../composables/useWatchedElement';
    import { APP_NAMESPACE } from '../constants';
    import {
        MittEventKey,
        Preference,
    } from '../enums';
    import { useExtensionStore } from '../store';
    import {
        type ActivityEntry,
        isBotUsername,
        staleBotEntries,
    } from '../utils/mergeRequestActivity';
    import {
        changesSinceReview,
        isInapplicableTask,
        reportName,
        taskCheckbox,
    } from '../utils/mergeRequestPage';
    import MergeReadinessPanel, {
        type Checklist,
        type MergeRequest,
        type OpenThread,
        type WidgetReport,
    } from './MergeReadinessPanel.vue';

    interface Props {
        iid: number,
        currentProjectPath: string,
        csrfToken: string,
    }

    const {
        iid,
        currentProjectPath,
        csrfToken,
    } = defineProps<Props>();

    const NEW_CLASS = 'glab-enhancer-new';
    const BOT_FOLD_CLASS = 'glab-enhancer-bot-fold';
    const FOLDED_CLASS = 'glab-enhancer-folded';
    const PANEL_ID = 'glab-enhancer-ready-panel';
    const MAX_LAST_SEEN = 300;
    const REVIEW_NOTE = /^(approved this merge request|requested changes|left review comments)/;

    const { getSetting } = useExtensionStore();
    const { gitlabUsername } = storeToRefs(useExtensionStore());
    const {
        on,
        off,
    } = useMitt();

    const isPanelEnabled = computed(() => !!getSetting(Preference.MR_SUMMARY_BAR, true));
    const isNewSinceVisitEnabled = computed(() => !!getSetting(Preference.MR_NEW_SINCE_VISIT, true));
    const isFoldBotNotesEnabled = computed(() => !!getSetting(Preference.MR_FOLD_BOT_NOTES, true));

    const mergeRequest: Ref<MergeRequest | null> = shallowRef(null);
    const reviewState: Ref<MergeRequestApprovals | null> = shallowRef(null);
    const failedJobs: Ref<FailedJob[]> = shallowRef([]);
    const mergeChecks: Ref<MergeCheck[]> = shallowRef([]);
    const versions: Ref<MergeRequestVersion[]> = shallowRef([]);
    const panelElement: Ref<HTMLElement | null> = shallowRef(null);
    const openThreads: Ref<OpenThread[]> = shallowRef([]);
    const newEntries: Ref<HTMLElement[]> = shallowRef([]);
    const reports: Ref<WidgetReport[]> = shallowRef([]);
    const checklist: Ref<Checklist> = shallowRef({
        done: 0,
        total: 0,
        firstOpen: null,
    });
    const myLastNoteAt: Ref<string | null> = ref(null);

    const sinceReview = computed(() => {
        // Only reviewers come back to see what changed
        if (!mergeRequest.value || mergeRequest.value.author?.username === gitlabUsername.value) {
            return null;
        }

        const changes = changesSinceReview(versions.value, myLastNoteAt.value);

        return changes
            ? {
                count: changes.count,
                url: `${mergeRequest.value.web_url}/diffs?diff_id=${changes.diffId}&start_sha=${changes.startSha}`,
            }
            : null;
    });

    // --- Merge request data ---

    async function load() {
        const [response, approvalData, checks] = await Promise.all([
            fetch(`/api/v4/projects/${encodeURIComponent(currentProjectPath)}/merge_requests/${iid}?is_custom=1&include_diverged_commits_count=true`),
            fetchMergeRequestApprovals(currentProjectPath, iid, csrfToken),
            fetchMergeChecks(currentProjectPath, iid, csrfToken),
        ]);

        if (response.ok) {
            mergeRequest.value = await response.json();
        }
        reviewState.value = approvalData;
        mergeChecks.value = checks;

        const data = mergeRequest.value;
        const pipeline = data?.head_pipeline;
        const [jobs, pushes] = await Promise.all([
            pipeline?.status === 'failed' ? fetchFailedJobs(currentProjectPath, pipeline.id) : [],
            data && data.state === 'opened' && data.author?.username !== gitlabUsername.value ? fetchMergeRequestVersions(currentProjectPath, iid) : [],
        ]);
        failedJobs.value = jobs;
        versions.value = pushes;
    }

    const debouncedLoad = debounce(load, 1000);

    function onBrowserRequestCompleted(data?: Record<string, any> | string | number) {
        // Approving, resolving and pushing change the merge status, reading does not
        if (typeof data === 'object' && data !== null && data['method'] !== 'GET' && !String(data['url']).includes('/api/graphql')) {
            debouncedLoad();
        }
    }

    // --- Since your last visit ---

    const lastSeenByMergeRequest: Ref<Map<string, number>> = useLocalStorage(`${APP_NAMESPACE}/mr-last-seen`, ref(new Map()));
    const lastSeenKey = `${currentProjectPath}!${iid}`;
    // Read once, so what was new when the page opened stays new while you read it
    const lastSeen = lastSeenByMergeRequest.value.get(lastSeenKey);
    let newestNoteId = 0;

    function rememberLastSeen() {
        if (!newestNoteId || !isNewSinceVisitEnabled.value) {
            return;
        }

        lastSeenByMergeRequest.value.delete(lastSeenKey);
        lastSeenByMergeRequest.value.set(lastSeenKey, Math.max(newestNoteId, lastSeen || 0));
        if (lastSeenByMergeRequest.value.size > MAX_LAST_SEEN) {
            lastSeenByMergeRequest.value.delete(lastSeenByMergeRequest.value.keys().next().value!);
        }
    }

    function noteIdOf(element: Element) {
        return parseInt(element.id.replace('note_', ''), 10) || 0;
    }

    function commentsOf(entry: Element) {
        return [entry, ...entry.querySelectorAll('[id^="note_"]')].filter(note => note.id.startsWith('note_') && !note.classList.contains('system-note'));
    }

    function authorOf(note: Element) {
        return note.querySelector('.author-name-link')?.getAttribute('data-username') || '';
    }

    /**
     * Whether an entry holds a comment by someone else that is newer than your last visit.
     * History, like pushes and submitted reviews, does not count.
     */
    function hasNewNote(entry: HTMLElement) {
        [entry, ...entry.querySelectorAll('[id^="note_"]')].forEach((note) => {
            newestNoteId = Math.max(newestNoteId, noteIdOf(note));
        });

        return lastSeen !== undefined && commentsOf(entry).some(note => noteIdOf(note) > lastSeen && authorOf(note) !== gitlabUsername.value);
    }

    // --- Old bot comments ---

    const reviewerBots = computed(() => new Set((reviewState.value?.reviewers.nodes || []).filter(reviewer => reviewer.bot).map(reviewer => reviewer.username)));
    const expandedBots = ref(new Set<string>());
    let botFoldSignature = '';

    function activityEntryOf(item: HTMLElement, isNew: boolean, hashTarget: Element | null): ActivityEntry {
        const isSystem = item.classList.contains('system-note');
        const comments = isSystem ? [] : commentsOf(item);
        // A collapsed resolved thread only renders its header, which names who started it
        const first = isSystem ? null : comments[0] || item;
        const starter = first ? authorOf(first) : '';
        const discussion = item.querySelector('.discussion[data-discussion-resolvable="true"]');

        let kind: ActivityEntry['kind'] = 'other';
        if (discussion) {
            kind = discussion.getAttribute('data-discussion-resolved') === 'true' ? 'resolved' : 'open';
        } else if (comments.length && comments.every(comment => authorOf(comment) === starter)) {
            kind = 'summary';
        }

        return {
            bot: isBotUsername(starter, reviewerBots.value) ? starter : '',
            kind,
            time: first?.querySelector('time')?.getAttribute('datetime') || '',
            // A link to a note opens it, and a new reply to a resolved thread is worth seeing
            keep: (!!hashTarget && item.contains(hashTarget)) || (kind === 'resolved' && isNew),
        };
    }

    function botFoldLabel(name: string, summaries: number, resolved: number, isExpanded: boolean) {
        const parts = [
            summaries ? `${summaries} earlier ${summaries === 1 ? 'review' : 'reviews'}` : '',
            resolved ? `${resolved} resolved ${resolved === 1 ? 'thread' : 'threads'}` : '',
        ].filter(Boolean).join(' and ');

        return `${isExpanded ? 'Hide' : 'Show'} ${parts} from ${name}`;
    }

    function toggleBotFold(bot: string) {
        const expanded = new Set(expandedBots.value);
        expanded.has(bot) ? expanded.delete(bot) : expanded.add(bot);
        expandedBots.value = expanded;
        botFoldSignature = '';
        scan();
    }

    function createBotFold(bot: string, name: string, summaries: number, resolved: number) {
        const isExpanded = expandedBots.value.has(bot);
        const fold = document.createElement('li');
        fold.className = `timeline-entry ${BOT_FOLD_CLASS}`;

        const button = document.createElement('button');
        button.type = 'button';
        button.className = `${BOT_FOLD_CLASS}__toggle`;
        button.setAttribute('aria-expanded', String(isExpanded));
        button.addEventListener('click', () => toggleBotFold(bot));

        const chevron = document.createElement('span');
        chevron.className = `${BOT_FOLD_CLASS}__chevron`;
        chevron.textContent = '›';

        button.append(chevron, botFoldLabel(name, summaries, resolved, isExpanded));
        fold.append(button);

        return fold;
    }

    /**
     * Folds every review summary of a bot but its newest, and the threads it started that are
     * resolved. Each bot gets one row beside its newest summary, on the side of the older ones.
     *
     * @returns The entries that are hidden
     */
    function foldBotNotes(list: Element, items: HTMLElement[], isNew: boolean[]) {
        const hashTarget = window.location.hash.startsWith('#note_') ? document.getElementById(window.location.hash.slice(1)) : null;
        const entries = items.map((item, index) => activityEntryOf(item, isNew[index], hashTarget));
        const groups = isFoldBotNotesEnabled.value ? staleBotEntries(entries) : [];

        const placements = groups.map((group) => {
            const folded = [...group.summaries, ...group.resolved].sort((a, b) => a - b);
            const isAfter = group.latest !== -1 && group.latest < folded[0];
            const anchor = items[group.latest !== -1 ? group.latest : folded[0]];

            return {
                group,
                folded,
                anchor,
                isAfter,
            };
        });

        const signature = placements.map(({ group, folded, anchor }) => `${group.bot}:${anchor.id || folded[0]}:${folded.map(index => items[index].id || index).join(',')}:${expandedBots.value.has(group.bot)}`).join('|');
        const rows = [...list.querySelectorAll(`:scope > .${BOT_FOLD_CLASS}`)];
        const isInPlace = rows.length === placements.length && placements.every(({ anchor, isAfter }, index) => (isAfter ? anchor.nextElementSibling : anchor.previousElementSibling) === rows[index]);

        if (signature !== botFoldSignature || !isInPlace) {
            rows.forEach(row => row.remove());
            placements.forEach(({ group, anchor, isAfter }) => {
                const name = anchor.querySelector('[data-testid="author-name"]')?.textContent?.trim() || group.bot;
                anchor.insertAdjacentElement(isAfter ? 'afterend' : 'beforebegin', createBotFold(group.bot, name, group.summaries.length, group.resolved.length));
            });
            botFoldSignature = signature;
        }

        const hidden = new Set(placements.filter(({ group }) => !expandedBots.value.has(group.bot)).flatMap(({ folded }) => folded.map(index => items[index])));
        items.forEach(item => item.classList.toggle(FOLDED_CLASS, hidden.has(item)));

        return hidden;
    }

    // --- Activity ---

    function threadOf(item: HTMLElement): OpenThread {
        const comments = commentsOf(item);
        const first = comments[0];

        return {
            element: item,
            starter: first ? authorOf(first) : '',
            starterName: first?.querySelector('[data-testid="author-name"]')?.textContent?.trim() || '',
            last: comments.length ? authorOf(comments[comments.length - 1]) : '',
            // The file title ends in a mode change, like "0 → 100644", for new files
            file: item.querySelector('.file-title-name, .js-file-title')?.textContent?.replace(/\s+\d+\s*→\s*\d+\s*$/, '').trim() || '',
        };
    }

    /**
     * Collects the open threads for the panel and marks what is new since your last visit. GitLab
     * adds and changes notes while you read, so this runs on every change.
     */
    function scan() {
        const list = document.querySelector('#notes-list');
        if (!list) {
            return;
        }

        const items = [...list.children].filter(item => !item.classList.contains(BOT_FOLD_CLASS)) as HTMLElement[];
        const open = items.filter(item => item.querySelector('.discussion[data-discussion-resolvable="true"]:not([data-discussion-resolved="true"])'));
        const isNew = items.map(hasNewNote);
        const hidden = foldBotNotes(list, items, isNew);
        let lastNoteAt = '';

        items.forEach((item, index) => {
            // Folded bot comments stay out of "new", so the panel never links to a hidden note
            item.classList.toggle(NEW_CLASS, isNewSinceVisitEnabled.value && isNew[index] && !hidden.has(item));

            // Your last review is your last comment, approval or submitted review
            const reviewNotes = item.classList.contains('system-note') && REVIEW_NOTE.test(item.querySelector('.system-note-message')?.textContent?.trim() || '') ? [item] : [];
            [...commentsOf(item), ...reviewNotes].filter(note => authorOf(note) === gitlabUsername.value).forEach((note) => {
                const time = note.querySelector('time')?.getAttribute('datetime') || '';
                lastNoteAt = time > lastNoteAt ? time : lastNoteAt;
            });
        });

        if (myLastNoteAt.value !== (lastNoteAt || null)) {
            myLastNoteAt.value = lastNoteAt || null;
        }

        const threads = open.map(threadOf);
        const threadSignature = (items: OpenThread[]) => items.map(thread => `${thread.element.id}:${thread.last}`).join('|');
        if (threadSignature(threads) !== threadSignature(openThreads.value) || threads.some((thread, index) => thread.element !== openThreads.value[index].element)) {
            openThreads.value = threads;
        }

        const fresh = items.filter(item => item.classList.contains(NEW_CLASS));
        if (fresh.length !== newEntries.value.length || fresh.some((item, index) => item !== newEntries.value[index])) {
            newEntries.value = fresh;
        }
    }

    // --- Reports and checklist, read from GitLab's own widgets ---

    useWatchedElement('.mr-state-widget', (widget) => {
        const container = widget.querySelector('.reports-widgets-container');
        const found = [...(container?.children || [])].map((report) => {
            const icon = report.querySelector('[data-testid^="status-"][data-testid$="-icon"]');
            const name = reportName(icon?.getAttribute('aria-label') || '');

            return name && icon
                ? {
                    name,
                    detail: report.querySelector('[data-testid="widget-extension-top-level"]')?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 100) || '',
                    isPassing: icon.getAttribute('data-testid') === 'status-success-icon',
                    element: report as HTMLElement,
                }
                : null;
        }).filter(Boolean) as WidgetReport[];

        const signature = (items: WidgetReport[]) => items.map(report => `${report.name}:${report.isPassing}:${report.detail}`).join('|');
        if (signature(found) !== signature(reports.value) || found.some((report, index) => report.element !== reports.value[index]?.element)) {
            reports.value = found;
        }
    });

    useWatchedElement('.detail-page-description .description', (description) => {
        const boxes = [...description.querySelectorAll('.md li.task-list-item')]
            .filter(item => !isInapplicableTask(item))
            .map(taskCheckbox)
            .filter(Boolean) as HTMLInputElement[];
        const done = boxes.filter(box => box.checked).length;
        const firstOpen = boxes.find(box => !box.checked)?.closest('li') || null;

        if (done !== checklist.value.done || boxes.length !== checklist.value.total || firstOpen !== checklist.value.firstOpen) {
            checklist.value = {
                done,
                total: boxes.length,
                firstOpen,
            };
        }
    });

    // --- Panel ---

    function placePanel() {
        // At the top of the overview, so it leaves the other tabs alone
        const description = document.querySelector('.issuable-discussion > .detail-page-description');
        let panel = document.getElementById(PANEL_ID);

        if (description && (!panel || panel.nextElementSibling !== description)) {
            panel?.remove();
            panel = document.createElement('div');
            panel.id = PANEL_ID;
            description.insertAdjacentElement('beforebegin', panel);
        }

        if (panelElement.value !== panel) {
            panelElement.value = panel;
        }
    }

    // --- Watching the page ---

    let observedList: Element | null = null;
    let frame = 0;
    const observer = new MutationObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(scan);
    });

    // The notes load after the page, and GitLab can replace the list when you change the activity filter
    useIntervalFn(() => {
        placePanel();

        const list = document.querySelector('#notes-list');
        if (list !== observedList) {
            observer.disconnect();
            observedList = list;

            if (list) {
                observer.observe(list, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['data-discussion-resolved'],
                });
                scan();
            }
        }
    }, 1000, { immediateCallback: true });

    watch([isNewSinceVisitEnabled, isFoldBotNotesEnabled, reviewerBots], scan);

    function onVisibilityChange() {
        if (document.visibilityState === 'hidden') {
            rememberLastSeen();
        }
    }

    onMounted(() => {
        load();
        on(MittEventKey.BROWSER_REQUEST_COMPLETED, onBrowserRequestCompleted);
        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('pagehide', rememberLastSeen);
    });

    onBeforeUnmount(() => {
        rememberLastSeen();
        observer.disconnect();
        off(MittEventKey.BROWSER_REQUEST_COMPLETED, onBrowserRequestCompleted);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('pagehide', rememberLastSeen);
        document.querySelectorAll(`.${NEW_CLASS}`).forEach(item => item.classList.remove(NEW_CLASS));
        document.querySelectorAll(`.${FOLDED_CLASS}`).forEach(item => item.classList.remove(FOLDED_CLASS));
        document.querySelectorAll(`.${BOT_FOLD_CLASS}`).forEach(row => row.remove());
        document.getElementById(PANEL_ID)?.remove();
    });
</script>
