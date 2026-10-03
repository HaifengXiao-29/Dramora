const dateFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

const dateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** e.g. "Oct 2, 2026". Formatted in UTC so server and client output match. */
export function formatDate(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

/** e.g. "Oct 2, 2026, 9:30 PM UTC". */
export function formatDateTime(iso: string): string {
  return `${dateTimeFormatter.format(new Date(iso))} UTC`;
}
