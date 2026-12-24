/**
 * 알림 구독 (pushNotify.ts)
 *
 * 학생 기기는 내 신고 소식을, 운영진·교사 개인 계정 기기는 담당 알림과 아침 요약을 받는다.
 */

import express from "express";
import { pushEnabled, vapidPublicKey, parseSubscription, upsertPushRecord, removePushPart, type PushRecord, upsertStaffPushRecord, staffRecipientsFor, buildDigestPush } from "../api/pushNotify";
import { rateLimit, LIMITS, safeError, ownerTokenHashes } from "../api/serverSecurity";
import { reportOwnerHashes } from "../reportRules";
import type { StaffSession } from "../api/staffAuth";
import { buildMorningDigest } from "../../src/utils/digest";
import { kstToday } from "../../src/utils/plannedDate";
import type { RouteContext } from "./context";

export function registerPushRoutes(ctx: RouteContext) {
  const {
    app, loadAllReports, loadInspections, storeSchemaHint: STORE_SCHEMA_HINT, loadPushRecords,
    savePushRecords, withPushLock, digestReports, sendPushAndPrune, deviceHash, sessionOf,
  } = ctx;

  // ---------------------------------------------------------------------------
  // 학생 알림 구독 (pushNotify.ts)
  // ---------------------------------------------------------------------------

  app.get("/api/push/config", (_req, res) => {
    return res.json({ ok: true, enabled: pushEnabled(), publicKey: vapidPublicKey() });
  });

  /**
   * 이 기기로 "내 신고" 알림을 받는다. 브라우저 구독 정보와 이 기기가 가진 소유 토큰을 함께 받는다.
   * 실제로 있는 신고의 토큰만 묶는다.
   */
  app.post("/api/push/subscribe", rateLimit("push", LIMITS.push), async (req, res) => {
    if (!pushEnabled()) return safeError(res, 503, "알림 기능이 설정되지 않았습니다.");
    const subscription = parseSubscription(req.body?.subscription);
    if (!subscription) return safeError(res, 400, "이 브라우저의 알림 구독 정보를 확인할 수 없습니다.");
    const hashes = ownerTokenHashes(req.body?.tokens);
    const active = loadAllReports().filter((report) => !report.deletedAt);
    const known = new Set(active.flatMap(reportOwnerHashes));
    const linked = [...hashes].filter((hash) => known.has(hash));
    // 공감한 신고가 있는 기기면 "나도 겪었어요" 해시도 묶는다. 처리 완료되면 "진짜 고쳐졌나요?" 를 묻는다.
    const meTooHash = deviceHash(req.body?.deviceToken, "metoo");
    const meTooLinked = meTooHash && active.some((report) => report.meTooHashes?.includes(meTooHash)) ? meTooHash : null;
    if (linked.length === 0 && !meTooLinked) return res.json({ ok: true, linked: 0 });
    try {
      await withPushLock(async () => {
        const { list, changed } = upsertPushRecord(loadPushRecords(), subscription, linked, undefined, meTooLinked);
        if (changed) await savePushRecords(list);
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    return res.json({ ok: true, linked: linked.length, meToo: Boolean(meTooLinked) });
  });

  app.post("/api/push/unsubscribe", rateLimit("push", LIMITS.push), async (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 1000) return safeError(res, 400, "요청이 올바르지 않습니다.");
    try {
      // 같은 브라우저에서 켠 운영진 담당 알림은 남긴다.
      await withPushLock(async () => {
        const { list, changed } = removePushPart(loadPushRecords(), endpoint, "student");
        if (changed) await savePushRecords(list);
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    return res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // 운영진·교사 담당 알림 — 개인 계정이 담당자로 지정되면 그 사람 기기로 알린다.
  // ---------------------------------------------------------------------------

  /** 담당 알림은 누구에게 보낼지 알아야 하므로 개인 계정으로만 켠다. */
  function requireAccountSession(req: express.Request, res: express.Response): StaffSession | null {
    const session = sessionOf(req);
    if (!session) {
      safeError(res, 401, "운영진 또는 교사 로그인이 필요합니다.");
      return null;
    }
    if (!session.accountId) {
      safeError(res, 403, "담당 알림은 개인 계정으로 로그인해야 켤 수 있습니다.");
      return null;
    }
    return session;
  }

  app.post("/api/staff/push/subscribe", rateLimit("push", LIMITS.push), async (req, res) => {
    const session = requireAccountSession(req, res);
    if (!session) return;
    if (!pushEnabled()) return safeError(res, 503, "알림 기능이 설정되지 않았습니다.");
    const subscription = parseSubscription(req.body?.subscription);
    if (!subscription) return safeError(res, 400, "이 브라우저의 알림 구독 정보를 확인할 수 없습니다.");
    // 아침 요약을 받을지 — 보내지 않으면 지금 값을 그대로 둔다(처음 켜면 받는다).
    const digest = typeof req.body?.digest === "boolean" ? req.body.digest : undefined;
    let saved: PushRecord | undefined;
    try {
      await withPushLock(async () => {
        const { list, changed } = upsertStaffPushRecord(loadPushRecords(), subscription, session.accountId as string, undefined, digest);
        if (changed) await savePushRecords(list);
        saved = list.find((record) => record.endpoint === subscription.endpoint);
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    const record = saved as PushRecord | undefined;
    return res.json({ ok: true, subscribed: true, digest: record?.staffDigest ?? true });
  });

  /** 이 브라우저가 내 계정의 담당 알림을 받고 있는지, 아침 요약도 받는지 */
  app.post("/api/staff/push/status", (req, res) => {
    const session = requireAccountSession(req, res);
    if (!session) return;
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 1000) return res.json({ ok: true, subscribed: false, digest: false });
    const record = loadPushRecords().find((item) => item.endpoint === endpoint && item.staffAccountId === session.accountId);
    return res.json({ ok: true, subscribed: Boolean(record), digest: Boolean(record) && record?.staffDigest !== false });
  });

  /**
   * 아침 요약 미리 받아 보기 — 지금 상태로 요약을 만들어 내 기기들(담당 알림을 켠 기기)로 보낸다.
   * 보낼 기기가 없어도 요약 문구는 돌려준다(화면에 보여 준다).
   */
  app.post("/api/staff/push/digest-test", rateLimit("digestTest", { windowMs: 10 * 60 * 1000, max: 5, message: "요약 미리 받기는 10분에 5번까지 할 수 있습니다." }), (req, res) => {
    const session = requireAccountSession(req, res);
    if (!session) return;
    const now = Date.now();
    const digest = buildMorningDigest({ name: session.name, schoolId: session.role === "teacher" ? session.schoolId : null }, digestReports(), loadInspections(), now);
    const records = pushEnabled() ? staffRecipientsFor(loadPushRecords(), [session.accountId as string]) : [];
    if (digest && records.length) sendPushAndPrune(records, buildDigestPush(digest, kstToday(now)));
    return res.json({ ok: true, text: digest?.body ?? null, sent: digest ? records.length : 0 });
  });

  /** 담당 알림 끄기. 같은 브라우저의 학생 알림은 남긴다. kept 가 false 면 브라우저 구독을 풀어도 된다. */
  app.post("/api/staff/push/unsubscribe", rateLimit("push", LIMITS.push), async (req, res) => {
    const session = requireAccountSession(req, res);
    if (!session) return;
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 1000) return safeError(res, 400, "요청이 올바르지 않습니다.");
    let kept = false;
    try {
      await withPushLock(async () => {
        const result = removePushPart(loadPushRecords(), endpoint, "staff", session.accountId);
        kept = result.kept;
        if (result.changed) await savePushRecords(result.list);
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    return res.json({ ok: true, kept });
  });
}
