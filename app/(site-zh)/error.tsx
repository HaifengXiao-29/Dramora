"use client";

import RootError from "@/app/(site)/error";

/**
 * Error boundary for the Chinese public pages (/zh/…; review item R-14): the
 * English site's component, which reads its copy from this root layout's
 * MessagesProvider (zh-CN) and links home to /zh. Digest only — never the
 * message or stack trace.
 */
export default function RootErrorZh(props: { error: Error & { digest?: string }; retry: () => void }) {
  return <RootError {...props} />;
}
