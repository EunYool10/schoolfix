/**
 * 백업과 되돌리기 (backupStore.ts)
 *
 * 백업 파일에는 저장소 문서를 그대로 담는다. 비밀번호 해시·로그인 세션·학생 알림 구독은 넣지 않는다.
 * 신고의 소유 토큰·기기 해시는 원본이 아니라 해시라서 넣는다(되돌렸을 때 "내 신고" 가 그대로 이어지게).
 *
 * 30분마다 도는 정리(runMaintenance): 하루 한 번 자동 백업, 아침 요약 알림, 오래 지난 삭제 사진 지우기.
 */

import { publicAccount } from "../api/staffAuth";
import { type BackupKind, type BackupInfo, backupName, expiredBackups, BACKUP_KEEP, kstDate, BACKUP_KINDS, BACKUP_NAME_PATTERN } from "../api/backupStore";
import { allPhotosOf } from "../reportRules";
import { facilityPhotos } from "./facility";
import type { StoredPhoto } from "../api/photoStore";
import type { StoredReport, SchoolApplication, SchoolCatalogEntry, NotificationSettings } from "../types";
import type { BlockedReporter } from "../api/abuseGuard";
import { safeError } from "../api/serverSecurity";
import type { RouteContext } from "./context";

export function registerBackupRoutes(ctx: RouteContext) {
  const {
    app, deletedPhotoRetentionDays: DELETED_PHOTO_RETENTION_DAYS, useSupabaseStore, withDocLock,
    loadAllReports, loadSchoolApplications, loadSettings: loadNotificationSettings,
    saveSettings: saveNotificationSettings, loadCustomSchools, saveCustomSchools, loadBlockedReporters,
    saveBlockedReporters, loadStaffAccounts, audit, maybeSendMorningDigest, saveSchoolApplications,
    withReportsLock, saveReports, photoBackend, photoCache, ensurePhotoBackend, removePhotos, requireAdmin,
    backupStore, reportsChanged,
  } = ctx;

  let backupStoreReady = false;

  async function ensureBackupStore() {
    if (!backupStoreReady) {
      await backupStore.init();
      backupStoreReady = true;
    }
  }

  /** 지금 저장소 상태를 백업 형태로 뜬다 (사진 제외). */
  function buildBackupSnapshot(kind: string) {
    const reports = loadAllReports();
    const applications = loadSchoolApplications();
    return {
      meta: {
        app: "schoolfix",
        format: 1,
        kind,
        exportedAt: new Date().toISOString(),
        dataStore: useSupabaseStore ? "supabase" : "local-json",
        counts: { reports: reports.length, schoolApplications: applications.length },
        includesPhotos: false,
        note: "비밀번호 해시, 로그인 세션, 학생 알림 구독은 포함하지 않습니다.",
      },
      reports,
      schoolApplications: applications,
      customSchools: loadCustomSchools(),
      blockedReporters: loadBlockedReporters(),
      settings: loadNotificationSettings(),
      staffAccounts: loadStaffAccounts().map(publicAccount),
    };
  }

  /** 백업을 보관소에 저장하고, 종류별로 오래된 것을 정리한다. */
  async function createStoredBackup(kind: BackupKind): Promise<BackupInfo> {
    await ensureBackupStore();
    const name = backupName(kind);
    const body = JSON.stringify(buildBackupSnapshot(kind));
    await backupStore.put(name, body);
    try {
      const expired = expiredBackups(await backupStore.list(kind), BACKUP_KEEP[kind]);
      if (expired.length) await backupStore.remove(expired);
    } catch (err) {
      console.error("[backup] 오래된 백업 정리 실패:", err instanceof Error ? err.message : err);
    }
    return { name, size: Buffer.byteLength(body), createdAt: new Date().toISOString() };
  }

  /** 오늘(한국 날짜) 자동 백업이 없으면 만든다. 서버가 잠들어 있었으면 깨어날 때 만든다. */
  let lastAutoBackupDate: string | null = null;

  async function maybeAutoBackup() {
    const today = kstDate();
    if (lastAutoBackupDate === today) return;
    await ensureBackupStore();
    const existing = await backupStore.list("auto");
    if (!existing.some((item) => item.name === backupName("auto"))) {
      const info = await createStoredBackup("auto");
      audit(null, "backup.auto", info.name);
      console.log(`[backup] 자동 백업을 만들었습니다: ${info.name}`);
    }
    lastAutoBackupDate = today;
  }

  /**
   * 삭제한 지 보관 기간이 지난 신고의 사진을 사진 저장소에서 지운다.
   * 글은 '삭제됨' 표시로 남는다(완전 삭제는 관리자가 '영구 삭제' 로 한다).
   */
  async function purgeDeletedPhotos() {
    const cutoff = Date.now() - DELETED_PHOTO_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const due = loadAllReports().filter((report) => report.deletedAt && Date.parse(report.deletedAt) < cutoff && allPhotosOf(report).length > 0);
    if (due.length === 0) return;
    let removed: StoredPhoto[] = [];
    await withReportsLock(async () => {
      removed = [];
      const all = loadAllReports();
      for (const report of all) {
        if (!report.deletedAt || Date.parse(report.deletedAt) >= cutoff) continue;
        const photos = allPhotosOf(report);
        if (photos.length === 0) continue;
        removed.push(...photos);
        report.photos = [];
        report.resolutionPhotos = [];
        for (const followup of report.followups ?? []) followup.photos = [];
      }
      if (removed.length) await saveReports(all);
    });
    await removePhotos(removed);
    console.log(`[photos] 삭제한 지 ${DELETED_PHOTO_RETENTION_DAYS}일이 지난 신고의 사진 ${removed.length}장을 지웠습니다.`);
  }

  /** 매일 할 일 — 자동 백업과 오래된 삭제 사진 정리. 서버가 깨어 있을 때 30분마다 확인한다. */
  async function runMaintenance() {
    await maybeAutoBackup().catch((err) => console.error("[backup] 자동 백업 실패:", err instanceof Error ? err.message : err));
    await purgeDeletedPhotos().catch((err) => console.error("[photos] 삭제 사진 정리 실패:", err instanceof Error ? err.message : err));
    await maybeSendMorningDigest().catch((err) => console.error("[push] 아침 요약 실패:", err instanceof Error ? err.message : err));
  }

  /** 백업 파일 내용이 맞는 형태인지 확인한다. 틀리면 무엇이 틀렸는지 알려 준다. */
  function validateBackup(data: unknown): { ok: true; backup: ReturnType<typeof buildBackupSnapshot> } | { ok: false; error: string } {
    const value = data as Record<string, unknown> | null;
    if (!value || typeof value !== "object") return { ok: false, error: "백업 파일 형식이 아닙니다." };
    const meta = value.meta as { app?: unknown } | undefined;
    if (meta?.app !== "schoolfix") return { ok: false, error: "SchoolFix 백업 파일이 아닙니다." };
    for (const key of ["reports", "schoolApplications", "customSchools", "blockedReporters"]) {
      if (!Array.isArray(value[key])) return { ok: false, error: `백업 파일에 ${key} 목록이 없습니다.` };
    }
    const reports = value.reports as Array<Record<string, unknown>>;
    if (!reports.every((report) => report && typeof report.id === "string" && typeof report.description === "string" && typeof report.createdAt === "string")) {
      return { ok: false, error: "백업 파일의 신고 형식이 올바르지 않습니다." };
    }
    return { ok: true, backup: value as unknown as ReturnType<typeof buildBackupSnapshot> };
  }

  /** 백업 내용으로 되돌린다. 계정·로그인 세션·학생 알림 구독은 그대로 둔다. */
  async function applyBackup(backup: ReturnType<typeof buildBackupSnapshot>) {
    await withReportsLock(() => saveReports(backup.reports as StoredReport[]));
    await withDocLock("school_applications", () => saveSchoolApplications(backup.schoolApplications as SchoolApplication[]));
    await withDocLock("custom_schools", () => saveCustomSchools(backup.customSchools as SchoolCatalogEntry[]));
    await withDocLock("blocked_reporters", () => saveBlockedReporters(backup.blockedReporters as BlockedReporter[]));
    if (backup.settings && typeof backup.settings === "object") {
      const restored = backup.settings as Partial<NotificationSettings>;
      await withDocLock("settings", async () => {
        const current = loadNotificationSettings();
        const next = { ...current };
        for (const key of ["allReports", "urgent", "applications", "monthly"] as const) {
          if (typeof restored[key] === "boolean") next[key] = restored[key] as boolean;
        }
        if (Array.isArray(restored.replyTemplates)) next.replyTemplates = restored.replyTemplates;
        if (Array.isArray(restored.notices)) next.notices = restored.notices;
        if (Array.isArray(restored.inspections)) next.inspections = restored.inspections;
        if (Array.isArray(restored.facilityMaps)) next.facilityMaps = restored.facilityMaps;
        if (Array.isArray(restored.workOrders)) next.workOrders = restored.workOrders;
        await saveNotificationSettings(next);
      });
    }
    reportsChanged();
  }

  /**
   * 전체 백업 내려받기 (관리자). 지금 상태를 바로 떠서 받는다.
   * photos=1 이면 사진을 data URL 로 함께 담는다. 사진이 많으면 커지므로 한 장씩 흘려 보낸다.
   */
  app.get("/api/staff/backup", async (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    const withPhotos = req.query.photos === "1";
    const snapshot = buildBackupSnapshot("download");
    snapshot.meta.includesPhotos = withPhotos;
    audit(session, "backup.download", withPhotos ? "지금 상태 (사진 포함)" : "지금 상태");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Disposition", `attachment; filename="schoolfix-backup-${snapshot.meta.exportedAt.slice(0, 10)}${withPhotos ? "-photos" : ""}.json"`);
    const json = JSON.stringify(snapshot);
    if (!withPhotos) return res.send(json);

    // 마지막 } 를 떼고 사진 항목을 이어 붙인다.
    res.write(`${json.slice(0, -1)},"photos":{`);
    let first = true;
    let missing = 0;
    for (const photo of [...snapshot.reports.flatMap(allPhotosOf), ...facilityPhotos(snapshot.settings)]) {
      let buffer = photoCache.get(photo.id) ?? null;
      if (!buffer) {
        try {
          buffer = (await ensurePhotoBackend()) ? await photoBackend.get(photo.id) : null;
        } catch (err) {
          console.error("[backup] 사진 읽기 실패:", photo.id, err instanceof Error ? err.message : err);
        }
      }
      if (!buffer) { missing += 1; continue; }
      res.write(`${first ? "" : ","}${JSON.stringify(photo.id)}:${JSON.stringify(`data:${photo.type};base64,${buffer.toString("base64")}`)}`);
      first = false;
    }
    res.end(`},"missingPhotos":${missing}}`);
  });

  /** 보관 중인 백업 목록 (관리자) */
  app.get("/api/staff/backups", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      await ensureBackupStore();
      const [auto, manual, beforeRestore] = await Promise.all(BACKUP_KINDS.map((kind) => backupStore.list(kind)));
      return res.json({ ok: true, store: backupStore.kind, keep: BACKUP_KEEP, data: { auto, manual, beforeRestore } });
    } catch (err) {
      return safeError(res, 502, "백업 목록을 불러오지 못했습니다.", err);
    }
  });

  /** 지금 백업 만들기 (관리자) */
  app.post("/api/staff/backups", async (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    try {
      const info = await createStoredBackup("manual");
      audit(session, "backup.create", info.name);
      return res.status(201).json({ ok: true, data: info });
    } catch (err) {
      return safeError(res, 502, "백업을 만들지 못했습니다.", err);
    }
  });

  /** 보관 중인 백업 파일 내려받기 (관리자) */
  app.get("/api/staff/backups/file", async (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    const name = typeof req.query.name === "string" ? req.query.name : "";
    if (!BACKUP_NAME_PATTERN.test(name)) return safeError(res, 400, "백업 이름이 올바르지 않습니다.");
    try {
      await ensureBackupStore();
      const body = await backupStore.get(name);
      if (body === null) return safeError(res, 404, "백업을 찾을 수 없습니다.");
      audit(session, "backup.download", name);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Disposition", `attachment; filename="schoolfix-${name.replace("/", "-")}"`);
      return res.send(body);
    } catch (err) {
      return safeError(res, 502, "백업을 불러오지 못했습니다.", err);
    }
  });

  /**
   * 백업으로 되돌리기 (총괄만). 보관 중인 백업 이름(name) 또는 내려받아 둔 백업 파일 내용(data)을 받는다.
   * 되돌리기 직전 상태를 before-restore 백업으로 먼저 남겨, 잘못 되돌렸어도 다시 되돌릴 수 있게 한다.
   * 계정·로그인 세션·학생 알림 구독은 바꾸지 않는다.
   */
  app.post("/api/staff/restore", async (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    if (session.role !== "owner") return safeError(res, 403, "백업으로 되돌리기는 총괄만 할 수 있습니다.");
    let data: unknown = req.body?.data;
    let source = "올린 파일";
    if (typeof req.body?.name === "string") {
      const name = req.body.name;
      if (!BACKUP_NAME_PATTERN.test(name)) return safeError(res, 400, "백업 이름이 올바르지 않습니다.");
      try {
        await ensureBackupStore();
        const body = await backupStore.get(name);
        if (body === null) return safeError(res, 404, "백업을 찾을 수 없습니다.");
        data = JSON.parse(body);
        source = name;
      } catch (err) {
        return safeError(res, 502, "백업을 불러오지 못했습니다.", err);
      }
    }
    const checked = validateBackup(data);
    if (!checked.ok) return safeError(res, 400, checked.error);
    let safety: BackupInfo;
    try {
      safety = await createStoredBackup("before-restore");
    } catch (err) {
      return safeError(res, 502, "되돌리기 전 상태를 백업하지 못해 중단했습니다. 잠시 후 다시 시도해주세요.", err);
    }
    try {
      await applyBackup(checked.backup);
    } catch (err) {
      return safeError(res, 500, `되돌리는 중 오류가 났습니다. 직전 상태는 ${safety.name} 에 있습니다.`, err);
    }
    audit(session, "backup.restore", source, `신고 ${checked.backup.reports.length}건 · 직전 상태 ${safety.name}`);
    return res.json({ ok: true, restored: { reports: checked.backup.reports.length }, safetyBackup: safety.name });
  });

  return { runMaintenance };
}
