import { describe, expect, it } from "vitest";

import {
  MEDIA_CALLBACK_MAX_BYTES,
  WEBHOOK_TOLERANCE_SECONDS,
  isUsableWebhookSecret,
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

describe("Kling's callbacks (callbacks page, read 2026-10-11)", () => {
  /** The documented test vector: secret, webhook-id, webhook-timestamp, body and expected signature. */
  const VECTOR = {
    secret: "whsec_dGVzdHNlY3JldHRlc3RzZWNyZXR0ZXN0c2VjcmV0MTI=",
    id: "9876543210",
    timestamp: "1781080794",
    body: '{"id":"1234567890","status":"succeeded","message":"","create_time":1781080778802,"update_time":1781080794151}',
    signature: "v1,UsKlJP00XoQyOn410NM9xv34sP+Gl0jnOO9Lcpr7NJ4=",
  };
  const headers = (overrides: Record<string, string> = {}) =>
    new Headers({ "webhook-id": VECTOR.id, "webhook-timestamp": VECTOR.timestamp, "webhook-signature": VECTOR.signature, ...overrides });
  // 2026-06-10T08:39:54Z: far outside ±300 s of today, so `now` is the vector's own time.
  const AT = new Date(Number(VECTOR.timestamp) * 1000);

  it("verifies Kling's documented test vector (its secret is standard base64 with + / = after whsec_)", () => {
    expect(verifyStandardWebhook({ rawBody: VECTOR.body, headers: headers(), secrets: [VECTOR.secret], now: AT })).toEqual({ ok: true });
    expect(verifyStandardWebhook({ rawBody: Buffer.from(VECTOR.body), headers: headers(), secrets: [VECTOR.secret], now: AT })).toEqual({ ok: true });
    // Headers are case-insensitive (Headers normalizes them).
    const upper = new Headers({ "Webhook-Id": VECTOR.id, "WEBHOOK-TIMESTAMP": VECTOR.timestamp, "Webhook-Signature": VECTOR.signature });
    expect(verifyStandardWebhook({ rawBody: VECTOR.body, headers: upper, secrets: [VECTOR.secret], now: AT })).toEqual({ ok: true });
    // During a rotation the header lists several signatures; any one matching is enough.
    const rotated = headers({ "webhook-signature": `v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= ${VECTOR.signature}` });
    expect(verifyStandardWebhook({ rawBody: VECTOR.body, headers: rotated, secrets: [VECTOR.secret], now: AT })).toEqual({ ok: true });
  });

  it("refuses the vector tampered with, signed with another secret, or replayed outside ±5 minutes", () => {
    const verify = (overrides: Partial<Parameters<typeof verifyStandardWebhook>[0]>) =>
      verifyStandardWebhook({ rawBody: VECTOR.body, headers: headers(), secrets: [VECTOR.secret], now: AT, ...overrides });
    expect(verify({ rawBody: VECTOR.body.replace("succeeded", "failed") })).toEqual({ ok: false, reason: "invalid_signature" });
    expect(verify({ headers: headers({ "webhook-id": "9876543211" }) })).toEqual({ ok: false, reason: "invalid_signature" });
    expect(verify({ secrets: [OTHER_SECRET] })).toEqual({ ok: false, reason: "invalid_signature" });
    expect(verify({ now: new Date(AT.getTime() + (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000) })).toEqual({ ok: false, reason: "stale_timestamp" });
    expect(verify({ now: new Date() })).toEqual({ ok: false, reason: "stale_timestamp" });
    // Without a Webhook Secret, Kling sends no signature headers at all.
    expect(verify({ headers: new Headers({ "content-type": "application/json; charset=utf-8" }) })).toEqual({ ok: false, reason: "missing_headers" });
  });

  it("reads the new-API shape: top-level id → task id, external_id → job id (lower-cased)", () => {
    expect(parseCallbackHint(VECTOR.body)).toEqual({ taskId: "1234567890" });
    const update = { id: "913827032734642185", status: "processing", external_id: JOB_ID.toUpperCase(), outputs: [], message: "anything" };
    expect(parseCallbackHint(JSON.stringify(update))).toEqual({ jobId: JOB_ID, taskId: "913827032734642185" });
    // Kling's console test callback names no job: unmatched (the route answers 200 and does nothing).
    const test = '{"id":"913827032734642185","status":"submitted","outputs":[],"message":"","create_time":1785901861504,"update_time":1785901861504}';
    expect(parseCallbackHint(test)).toEqual({ taskId: "913827032734642185" });
    // An empty or malformed external_id is no job id; the task id still counts.
    expect(parseCallbackHint({ id: "t1", external_id: "" })).toEqual({ taskId: "t1" });
    expect(parseCallbackHint({ id: "t 1", external_id: "not-a-uuid" })).toEqual({});
  });

  it("returns only ids from a new-shape callback — never its status, outputs (URLs) or billing", () => {
    const body = {
      id: "t2",
      status: "succeeded",
      external_id: JOB_ID,
      outputs: [{ type: "video", url: "https://evil.example/v.mp4", watermark_url: "https://evil.example/w.mp4" }],
      billing: [{ charge_type: "unit", amount: "0" }],
    };
    const hint = parseCallbackHint(JSON.stringify(body));
    expect(hint).toEqual({ jobId: JOB_ID, taskId: "t2" });
    expect(Object.keys(hint).sort()).toEqual(["jobId", "taskId"]);
  });

  it("keeps reading the legacy shape, and prefers the new fields when a body has both", () => {
    const legacy = { task_id: "t3", task_status: "succeed", task_info: { external_task_id: JOB_ID } };
    expect(parseCallbackHint(legacy)).toEqual({ jobId: JOB_ID, taskId: "t3" });
    const other = "11111111-1111-4111-8111-111111111111";
    expect(parseCallbackHint({ ...legacy, id: "t4", external_id: other })).toEqual({ jobId: other, taskId: "t4" });
    expect(parseCallbackHint({ data: { task_id: "t5", task_info: { external_task_id: JOB_ID } }, id: "t6" })).toEqual({ jobId: JOB_ID, taskId: "t6" });
  });
});

describe("isUsableWebhookSecret", () => {
  it("accepts what verification can use (16–128-byte base64 keys, with or without whsec_) and nothing else", () => {
    expect(isUsableWebhookSecret("whsec_dGVzdHNlY3JldHRlc3RzZWNyZXR0ZXN0c2VjcmV0MTI=")).toBe(true);
    expect(isUsableWebhookSecret(SECRET)).toBe(true);
    expect(isUsableWebhookSecret(SECRET.slice("whsec_".length))).toBe(true);
    for (const secret of ["", "whsec_", "whsec_c2hvcnQ=", "whsec_not base64!", `whsec_${Buffer.alloc(129).toString("base64")}`, 42 as unknown as string]) {
      expect(isUsableWebhookSecret(secret), String(secret)).toBe(false);
    }
  });
});
