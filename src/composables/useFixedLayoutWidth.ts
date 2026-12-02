import {
    onBeforeUnmount,
    type Ref,
    watch,
} from 'vue';
import { PageType } from '../enums';

const LIMITED_CLASS = 'container-limited';

// Since 19.6 GitLab leaves the merge request lists full width, even when you chose a fixed layout width
const PAGES = [
    PageType.PROJECT_MERGE_REQUESTS,
    PageType.GROUP_MERGE_REQUESTS,
];

/**
 * Gives the merge request lists the same width limit as the other pages, when you chose "Fixed"
 * as your layout width in GitLab's preferences.
 */
export function useFixedLayoutWidth(pageType: Ref<PageType | string | null | undefined>) {
    const isFluid = (window as Window & { gon?: { fluid_layout?: boolean } }).gon?.fluid_layout !== false;
    let limited: Element | null = null;

    function release() {
        limited?.classList.remove(LIMITED_CLASS);
        limited = null;
    }

    function apply() {
        const container = document.querySelector('main.content')?.closest('.container-fluid') || null;
        if (isFluid || !PAGES.includes(pageType.value as PageType) || !container) {
            release();
            return;
        }

        if (!container.classList.contains(LIMITED_CLASS)) {
            container.classList.add(LIMITED_CLASS);
            limited = container;
        }
    }

    watch(pageType, apply, { immediate: true });

    onBeforeUnmount(release);
}
