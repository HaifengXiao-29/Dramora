/**
 * One-time notices shown as a toast after a server-side redirect
 * (e.g. "Project deleted"). Actions append `?notice=<code>`; FlashToast reads
 * it once and removes it from the URL. Only known codes are displayed, so the
 * query string cannot inject arbitrary text.
 */

export const NOTICES = {
  "project-created": "Project created.",
  "project-deleted": "Project deleted.",
  "story-created": "Story created.",
  "story-saved": "Story saved. You can generate it from here.",
  "story-saved-no-credits": "Story saved. You need more credits to generate it.",
} as const;

export type NoticeCode = keyof typeof NOTICES;

export const NOTICE_PARAM = "notice";

export function withNotice(path: string, code: NoticeCode): string {
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}${NOTICE_PARAM}=${code}`;
}

export function getNoticeMessage(code: string | null): string | null {
  if (!code || !Object.hasOwn(NOTICES, code)) return null;
  return NOTICES[code as NoticeCode];
}
