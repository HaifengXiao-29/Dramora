import { describe, expect, it } from "vitest";

import {
  MEDIA_CALLBACK_MAX_BYTES,
  WEBHOOK_TOLERANCE_SECONDS,
  parseCallbackHint,
  verifyStandardWebhook,
} from "@/lib/media/callbacks";
import { FakeClock, FakeVideoProvider, fakeCallbackSecret, signCallback, type SignedCallback } from "@/tests/support/fake-media";

const SECRET = fakeCallbackSecret();
const OTHER_SECRET = fakeCallbackSecret("another-secret");
const NOW = new Date("2026-10-10T12:00:00.000Z");
const JOB_ID = "6f9619ff-8b86-4d01-b42d-00c04fc964ff";
const BODY = JSON.stringify({ data: { task_id: "task_1", task_status: "succeeded", task_info: { external_task_id: JOB_ID } } });

function signed(options: Partial<Parameters<typeof signCallback>[0]> = {}): SignedCallback {
  return signCallback({ secret: SECRET, body: BODY, now: NOW, id: "msg_1", ...options });
}

function verify(callback: SignedCallback, overrides: Partial<Parameters<typeof verifyStandardWebhook>[0]> = {}) {
  return verifyStandardWebhook({ rawBody: callback.body, headers: callback.headers, secrets: [SECRET], now: NOW, ...overrides });
}

function withHeader(callback: SignedCallback, name: string, value: string | null): SignedCallback {
  const headers = new Headers(callback.headers);
  if (value === null) headers.delete(name);
  else headers.set(name, value);
  return { ...callback, headers };
}

describe("verifyStandardWebhook", () => {
  it("accepts a correctly signed callback", () => {
    expect(verify(signed())).toEqual({ ok: true });
  });

  it("matches the Standard Webhooks reference signature (HMAC-SHA256 of id.timestamp.body with the base64 key)", () => {
    // The specification's own example values.
    const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    const id = "msg_p5jXN8AQM9LWM0D4loKWxJek";
    const timestamp = "1614265330";
    const body = '{"test": 2432232314}';
    const headers = new Headers({
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    });
    expect(verifyStandardWebhook({ rawBody: body, headers, secrets: [secret], now: new Date(Number(timestamp) * 1000) })).toEqual({ ok: true });
    // The same key without the whsec_ prefix, and the body as raw bytes.
    expect(
      verifyStandardWebhook({ rawBody: Buffer.from(body), headers, secrets: [secret.slice(6)], now: new Date(Number(timestamp) * 1000) }),
    ).toEqual({ ok: true });
  });

  it("refuses a tampered body (even a single byte or added whitespace)", () => {
    const callback = signed();
    expect(verify({ ...callback, body: callback.body.replace("succeeded", "failed") })).toEqual({ ok: false, reason: "invalid_signature" });
    expect(verify({ ...callback, body: `${callback.body} ` })).toEqual({ ok: false, reason: "invalid_signature" });
    expect(verify(callback, { rawBody: Buffer.from(callback.body.replace(JOB_ID, JOB_ID.replace("f", "e"))) })).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
  });

  it("refuses a signature made with another secret, and a tampered id or timestamp", () => {
    expect(verify(signed({ secret: OTHER_SECRET }))).toEqual({ ok: false, reason: "invalid_signature" });
    expect(verify(withHeader(signed(), "webhook-id", "msg_2"))).toEqual({ ok: false, reason: "invalid_signature" });
    const timestamp = String(Math.floor(NOW.getTime() / 1000) + 1);
    expect(verify(withHeader(signed(), "webhook-timestamp", timestamp))).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("accepts any of several v1 signatures and any configured secret (key rotation), ignoring other versions", () => {
    const good = signed().headers.get("webhook-signature") as string;
    const wrong = signed({ secret: OTHER_SECRET }).headers.get("webhook-signature") as string;
    expect(verify(withHeader(signed(), "webhook-signature", `v1a,abc ${wrong} ${good}`))).toEqual({ ok: true });
    expect(verify(withHeader(signed(), "webhook-signature", `${wrong} v2,${good.slice(3)}`))).toEqual({ ok: false, reason: "invalid_signature" });
    expect(verify(signed({ secret: OTHER_SECRET }), { secrets: ["not a secret", SECRET, OTHER_SECRET] })).toEqual({ ok: true });
  });

  it("refuses malformed signature headers and too many signatures", () => {
    for (const value of ["", "v1", "v1,", "v1,!!!not-base64", "garbage", "v1,AAAA"]) {
      const result = verify(withHeader(signed(), "webhook-signature", value));
      expect(result.ok, value).toBe(false);
    }
    const good = signed().headers.get("webhook-signature") as string;
    const many = `${Array.from({ length: 16 }, () => "v1,AAAA").join(" ")} ${good}`;
    expect(verify(withHeader(signed(), "webhook-signature", many))).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it.each(["webhook-id", "webhook-timestamp", "webhook-signature"])("refuses a callback without %s", (name) => {
    expect(verify(withHeader(signed(), name, null))).toEqual({ ok: false, reason: "missing_headers" });
  });

  it("refuses ids that could re-split the signed content, and non-numeric timestamps", () => {
    expect(verify(signed({ id: "msg.1" }))).toEqual({ ok: false, reason: "invalid_id" });
    expect(verify(signed({ id: "msg 1" }))).toEqual({ ok: false, reason: "invalid_id" });
    expect(verify(signed({ id: "x".repeat(257) }))).toEqual({ ok: false, reason: "invalid_id" });
    for (const timestamp of ["-1", "1e9", "12.5", "0x10", "abc", "1".repeat(13)]) {
      expect(verify(signed({ timestamp })), timestamp).toEqual({ ok: false, reason: "invalid_timestamp" });
    }
  });

  it(`accepts timestamps up to ${WEBHOOK_TOLERANCE_SECONDS} s away and refuses stale or future ones`, () => {
    const at = (offsetSeconds: number) => new Date(NOW.getTime() + offsetSeconds * 1000);
    expect(verify(signed({ now: at(-WEBHOOK_TOLERANCE_SECONDS) }))).toEqual({ ok: true });
    expect(verify(signed({ now: at(WEBHOOK_TOLERANCE_SECONDS) }))).toEqual({ ok: true });
    expect(verify(signed({ now: at(-WEBHOOK_TOLERANCE_SECONDS - 1) }))).toEqual({ ok: false, reason: "stale_timestamp" });
    expect(verify(signed({ now: at(WEBHOOK_TOLERANCE_SECONDS + 1) }))).toEqual({ ok: false, reason: "future_timestamp" });
    // A day-old callback replayed with its genuine signature.
    expect(verify(signed({ now: at(-86_400) }))).toEqual({ ok: false, reason: "stale_timestamp" });
  });

  it("refuses everything when no usable secret is configured", () => {
    for (const secrets of [[], [""], ["whsec_"], ["whsec_not base64!"], [`whsec_${Buffer.alloc(8).toString("base64")}`]]) {
      expect(verify(signed(), { secrets }), JSON.stringify(secrets)).toEqual({ ok: false, reason: "no_secret" });
    }
  });

  it("verifies a replayed (duplicate) callback again — the id is no replay protection, the callback is only a hint", () => {
    const callback = signed();
    expect(verify(callback)).toEqual({ ok: true });
    expect(verify(callback)).toEqual({ ok: true });
    // What a verified duplicate can do: name the same ids again. Never a status, URL or cost.
    expect(parseCallbackHint(callback.body)).toEqual({ jobId: JOB_ID, taskId: "task_1" });
  });

  it("signs the exact bytes: a body re-encoded differently doesn't verify", () => {
    const body = JSON.stringify({ data: { task_id: "t", note: "café" } });
    const callback = signed({ body });
    expect(verify(callback)).toEqual({ ok: true });
    const latin1 = Buffer.from(body, "latin1");
    expect(verify(callback, { rawBody: latin1 })).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("works with the fake provider's signed callbacks, current and legacy shapes", async () => {
    const clock = new FakeClock(NOW);
    const video = new FakeVideoProvider();
    const request = { jobId: JOB_ID, prompt: "p", firstFrameUrl: "https://x.test/f.png", durationSeconds: 5, audio: "native" } as const;
    const { taskId } = await video.submit(request, new AbortController().signal);
    for (const legacy of [false, true]) {
      const callback = video.callbackFor(taskId, { secret: SECRET, now: clock.now(), legacy });
      expect(verifyStandardWebhook({ rawBody: callback.body, headers: callback.headers, secrets: [SECRET], now: clock.now() })).toEqual({ ok: true });
      expect(parseCallbackHint(callback.body)).toEqual({ jobId: JOB_ID, taskId });
    }
    // Five minutes later the same callback is stale.
    const callback = video.callbackFor(taskId, { secret: SECRET, now: clock.now() });
    clock.advance((WEBHOOK_TOLERANCE_SECONDS + 1) * 1000);
    expect(verifyStandardWebhook({ rawBody: callback.body, headers: callback.headers, secrets: [SECRET], now: clock.now() })).toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
  });
});

describe("parseCallbackHint", () => {
  it("reads the job and task ids from the current shape", () => {
    expect(parseCallbackHint(BODY)).toEqual({ jobId: JOB_ID, taskId: "task_1" });
    expect(parseCallbackHint(JSON.parse(BODY))).toEqual({ jobId: JOB_ID, taskId: "task_1" });
  });

  it("reads the legacy shape (task fields at the top level)", () => {
    const legacy = { task_id: "task_2", task_status: "processing", task_info: { external_task_id: JOB_ID.toUpperCase() } };
    expect(parseCallbackHint(JSON.stringify(legacy))).toEqual({ jobId: JOB_ID, taskId: "task_2" });
    expect(parseCallbackHint({ external_task_id: JOB_ID })).toEqual({ jobId: JOB_ID });
  });

  it("returns only ids — never a status, result URL, cost or other field", () => {
    const body = {
      data: {
        task_id: "task_3",
        task_status: "succeeded",
        task_info: { external_task_id: JOB_ID },
        task_result: { videos: [{ url: "https://evil.example/video.mp4" }] },
        cost: 0,
        user_id: "someone-else",
      },
    };
    const hint = parseCallbackHint(JSON.stringify(body));
    expect(hint).toEqual({ jobId: JOB_ID, taskId: "task_3" });
    expect(Object.keys(hint).sort()).toEqual(["jobId", "taskId"]);
  });

  it("drops ids that aren't ids, keeping the rest", () => {
    expect(parseCallbackHint({ data: { task_id: "task 4; drop table", task_info: { external_task_id: JOB_ID } } })).toEqual({ jobId: JOB_ID });
    expect(parseCallbackHint({ data: { task_id: "task_5", task_info: { external_task_id: "not-a-uuid" } } })).toEqual({ taskId: "task_5" });
    expect(parseCallbackHint({ task_id: "x".repeat(129) })).toEqual({});
    expect(parseCallbackHint({ task_id: 42, task_info: "nope", data: [] })).toEqual({});
  });

  it("is {} for anything unparseable, empty or oversized", () => {
    for (const body of ["", "not json", "null", "[]", "42", '"text"', "{", undefined, null, 7]) {
      expect(parseCallbackHint(body), String(body)).toEqual({});
    }
    const oversized = JSON.stringify({ task_id: "task_6", pad: "x".repeat(MEDIA_CALLBACK_MAX_BYTES) });
    expect(parseCallbackHint(oversized)).toEqual({});
  });
});
