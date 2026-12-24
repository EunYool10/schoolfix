/**
 * 운영진 화면 "알림" 탭 — 웹훅 알림 설정, 테스트 알림, 월간 보고 다시 보내기 (운영진만).
 */

import { webhookChannel, sendTestNotification, lastNotifyResult, sendMonthlyNotification } from "../api/notify";
import { safeError, rateLimit } from "../api/serverSecurity";
import type { RouteContext } from "./context";

export function registerNotificationRoutes(ctx: RouteContext) {
  const {
    app, findSchool, withDocLock, loadSettings: loadNotificationSettings,
    saveSettings: saveNotificationSettings, storeSchemaHint: STORE_SCHEMA_HINT, audit, publicBaseUrl,
    summarizeMonth, requireStaff,
  } = ctx;

  // --- 운영진 화면 "알림" 탭 ------------------------------------------------------

  /** 알림 연결 상태와 설정. 웹훅 주소 자체는 비밀값이라 내보내지 않는다. */
  app.get("/api/staff/notifications", (req, res) => {
    if (!requireStaff(req, res)) return;
    const settings = loadNotificationSettings();
    return res.json({
      ok: true,
      data: {
        channel: webhookChannel(process.env.NOTIFY_WEBHOOK_URL),
        minRisk: ["긴급", "높음", "중간", "낮음"].includes(process.env.NOTIFY_MIN_RISK || "") ? process.env.NOTIFY_MIN_RISK : "긴급",
        linkConfigured: Boolean(publicBaseUrl()),
        allReports: settings.allReports,
        urgent: settings.urgent,
        applications: settings.applications,
        monthly: settings.monthly,
        lastMonthlyReport: settings.lastMonthlyReport,
      },
    });
  });

  app.patch("/api/staff/notifications", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    const body = req.body || {};
    const keys = ["allReports", "urgent", "applications", "monthly"] as const;
    const changes = keys.filter((key) => typeof body[key] === "boolean");
    try {
      await withDocLock("settings", async () => {
        const next = { ...loadNotificationSettings() };
        for (const key of changes) next[key] = body[key];
        await saveNotificationSettings(next);
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    if (changes.length) audit(session, "settings.notifications", null, changes.map((key) => `${key}=${body[key] ? "켬" : "끔"}`).join(", "));
    return res.json({ ok: true });
  });

  app.post("/api/staff/notifications/test", rateLimit("notifyTest", { windowMs: 10 * 60 * 1000, max: 5, message: "테스트 알림은 10분에 5번까지 보낼 수 있습니다." }), async (req, res) => {
    if (!requireStaff(req, res)) return;
    if (!webhookChannel(process.env.NOTIFY_WEBHOOK_URL)) return safeError(res, 400, "NOTIFY_WEBHOOK_URL 환경변수가 설정되지 않았습니다.");
    const sent = await sendTestNotification();
    if (sent) return res.json({ ok: true });
    const reason = lastNotifyResult()?.error;
    return safeError(res, 502, `알림을 보내지 못했습니다${reason ? ` (${reason})` : ""}. 웹훅 주소가 올바른지, 디스코드에서 웹훅이 삭제되지 않았는지 확인해주세요.`);
  });

  /** 선택한 달의 월간 보고를 지금 보낸다. 학교를 지정하면 그 학교만 담는다. */
  app.post("/api/staff/notifications/monthly", rateLimit("notifyMonthly", { windowMs: 10 * 60 * 1000, max: 10, message: "잠시 후 다시 시도해주세요." }), async (req, res) => {
    if (!requireStaff(req, res)) return;
    if (!webhookChannel(process.env.NOTIFY_WEBHOOK_URL)) return safeError(res, 400, "NOTIFY_WEBHOOK_URL 환경변수가 설정되지 않았습니다.");
    const month = typeof req.body?.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.body.month) ? req.body.month : null;
    if (!month) return safeError(res, 400, "보낼 달을 확인해주세요.");
    const school = req.body?.schoolId ? findSchool(req.body.schoolId) : undefined;
    if (req.body?.schoolId && !school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const sent = await sendMonthlyNotification(month, summarizeMonth(month, school?.id), publicBaseUrl());
    return sent ? res.json({ ok: true }) : safeError(res, 502, "알림을 보내지 못했습니다. 웹훅 주소를 확인해주세요.");
  });
}
