/**
 * Task counts computed from a project page's live task list, keyed by project id.
 * The sidebar prefers these over the server-loaded counts so ticks show immediately.
 * `open` is every open task; `active` leaves out those on hold, and is the number shown.
 */
export const liveCounts = $state<Record<string, { open: number; active: number }>>({});
