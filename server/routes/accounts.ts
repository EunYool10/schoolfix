/**
 * 운영진·교사 로그인과 개인 계정 (staffAuth.ts)
 *
 * 로그인·로그아웃·내 비밀번호 바꾸기, 계정 관리와 총괄 넘기기(관리자), 운영 기록 보기(관리자).
 */

import express from "express";
import bcrypt from "bcryptjs";
import { type StaffSession, isAdminRole, ROLE_LABEL, readSessionToken, setSessionCookie, type StaffAccount, DUMMY_PASSWORD_HASH, normalizeUsername, MASTER_USERNAME, clearSessionCookies, passwordError, type StaffRole, publicAccount, hasOwner, usernameError, displayNameError, newAccountId, assignableRoles, canManageAccount, canAssignOwner } from "../api/staffAuth";
import { failureLimit, LIMITS, safeError, isStaffPasswordConfigured, verifyStaffPassword, isTeacherPasswordConfigured, verifyTeacherPassword } from "../api/serverSecurity";
import { auditCategory, type AuditCategory, type AuditAction } from "../api/auditLog";
import type { RouteContext } from "./context";

export function registerAccountRoutes(ctx: RouteContext) {
  const {
    app, loadSchools, findSchool, storeSchemaHint: STORE_SCHEMA_HINT, loadStaffAccounts, saveStaffAccounts,
    withAccountsLock, staffSessions, loadAudit, auditSaveStatus, audit, sessionOf, requireAdmin,
  } = ctx;

  function sessionPayload(session: StaffSession) {
    return {
      ok: true,
      authenticated: true,
      // 예전 화면과의 호환을 위해 총괄·관리자·운영진은 "staff" 로 내보낸다.
      role: session.role === "teacher" ? "teacher" : "staff",
      isAdmin: isAdminRole(session.role),
      isOwner: session.role === "owner",
      roleLabel: ROLE_LABEL[session.role],
      name: session.name,
      schoolId: session.schoolId,
      hasAccount: Boolean(session.accountId),
      // 내 계정 id — 화면이 "내가 남긴 메모" 를 알아보는 데 쓴다(본인 세션에만 돌려준다).
      accountId: session.accountId ?? null,
    };
  }

  /** 새 세션을 시작한다. 같은 브라우저의 이전 세션은 끝낸다. */
  function startSession(req: express.Request, res: express.Response, data: Omit<StaffSession, "tokenHash" | "createdAt" | "expiresAt">): StaffSession {
    staffSessions.revoke(readSessionToken(req));
    const token = staffSessions.create(data);
    setSessionCookie(res, token);
    return staffSessions.get(token) as StaffSession;
  }

  /** 로그인 성공 — 세션을 시작하고 운영 기록에 남긴다. */
  function loginResponse(req: express.Request, res: express.Response, data: Omit<StaffSession, "tokenHash" | "createdAt" | "expiresAt">) {
    const session = startSession(req, res, data);
    audit(session, "login", session.schoolId ? findSchool(session.schoolId)?.schoolName ?? session.schoolId : null);
    return res.json(sessionPayload(session));
  }

  /**
   * 개인 계정 로그인 확인. 없는 아이디나 꺼진 계정도 같은 시간만큼 비교해,
   * 응답 시간으로 아이디가 있는지 알 수 없게 한다.
   */
  async function verifyAccountLogin(username: string, password: unknown): Promise<StaffAccount | null> {
    const account = loadStaffAccounts().find((item) => item.username === username && !item.disabled);
    if (typeof password !== "string" || !password || password.length > 72) return null;
    const valid = await bcrypt.compare(password, account?.passwordHash ?? DUMMY_PASSWORD_HASH).catch(() => false);
    return valid && account ? account : null;
  }

  /** 로그인 실패 제한 — 틀린 비밀번호만 센다. 학교 공용 IP 의 정상 로그인은 막지 않는다. */
  const loginFailures = failureLimit("staffLogin", LIMITS.staffLogin);

  /** 비밀번호를 확인하는 경로를 감싼다. 확인이 끝날 때까지 시도 하나를 잡아 두어 동시에 보낸 시도도 한도 안에서만 확인한다. */
  function loginGuard(handler: (req: express.Request, res: express.Response) => Promise<unknown>) {
    return async (req: express.Request, res: express.Response) => {
      const wait = loginFailures.blockedFor(req);
      const done = wait ? null : loginFailures.begin(req);
      if (!done) {
        res.setHeader("Retry-After", String(wait || 1));
        return res.status(429).json({ ok: false, error: loginFailures.message });
      }
      try {
        return await handler(req, res);
      } finally {
        done();
      }
    };
  }

  function loginFailed(req: express.Request, res: express.Response, message: string) {
    loginFailures.fail(req);
    return safeError(res, 401, message);
  }

  /** 마지막 로그인 시각. 저장에 실패해도 로그인은 막지 않는다. */
  function touchLastLogin(accountId: string) {
    void withAccountsLock(async () => {
      const list = loadStaffAccounts();
      const account = list.find((item) => item.id === accountId);
      if (!account) return;
      account.lastLoginAt = new Date().toISOString();
      await saveStaffAccounts(list);
    }).catch((err) => console.error("[staff] 마지막 로그인 시각 저장 실패:", err instanceof Error ? err.message : err));
  }

  function accountSession(account: StaffAccount): Omit<StaffSession, "tokenHash" | "createdAt" | "expiresAt"> {
    return { role: account.role, accountId: account.id, name: account.displayName, schoolId: account.role === "teacher" ? account.schoolId : null };
  }

  app.get("/api/staff/session", (req, res) => {
    const session = sessionOf(req);
    if (!session) return res.json({ ok: true, authenticated: false, role: null, schoolId: null });
    return res.json(sessionPayload(session));
  });

  /**
   * 운영진 로그인.
   *  - 아이디를 비우거나 admin 이면 공용 비밀번호(STAFF_PASSWORD_HASH) — 관리자 권한
   *  - 그 밖의 아이디는 개인 계정. 교사 계정으로 들어오면 소속 학교만 관리한다.
   */
  app.post("/api/staff/login", loginGuard(async (req, res) => {
    const username = normalizeUsername(req.body?.username);
    if (!username || username === MASTER_USERNAME) {
      if (!isStaffPasswordConfigured()) {
        console.error("[staff] STAFF_PASSWORD_HASH 환경변수가 설정되지 않았습니다.");
        return loadStaffAccounts().length > 0
          ? safeError(res, 401, "아이디와 비밀번호를 입력해주세요.")
          : safeError(res, 503, "운영진 로그인을 사용할 수 없습니다.");
      }
      if (!await verifyStaffPassword(req.body?.password)) {
        return loginFailed(req, res, username ? "아이디 또는 비밀번호가 올바르지 않습니다." : "비밀번호가 올바르지 않습니다.");
      }
      return loginResponse(req, res, { role: "admin", accountId: null, name: "공용 운영진 계정", schoolId: null });
    }
    const account = await verifyAccountLogin(username, req.body?.password);
    if (!account) return loginFailed(req, res, "아이디 또는 비밀번호가 올바르지 않습니다.");
    touchLastLogin(account.id);
    return loginResponse(req, res, accountSession(account));
  }));

  /**
   * 교사 로그인.
   *  - 아이디를 비우면 학교 공용 비밀번호(SCHOOL_TEACHER_PASSWORD_HASHES)
   *  - 아이디가 있으면 개인 계정. 교사 계정은 이 학교 소속이어야 한다.
   */
  app.post("/api/staff/teacher-login", loginGuard(async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const username = normalizeUsername(req.body?.username);
    if (username) {
      const account = await verifyAccountLogin(username, req.body?.password);
      if (!account) return loginFailed(req, res, "아이디 또는 비밀번호가 올바르지 않습니다.");
      if (account.role === "teacher" && account.schoolId !== school.id) return safeError(res, 403, "다른 학교의 교사 계정입니다. 소속 학교를 선택한 뒤 로그인해주세요.");
      touchLastLogin(account.id);
      return loginResponse(req, res, accountSession(account));
    }
    if (!isTeacherPasswordConfigured(school.id)) return safeError(res, 503, "이 학교의 교사 공용 비밀번호가 설정되지 않았습니다. 개인 계정이 있으면 아이디를 입력해주세요.");
    if (!await verifyTeacherPassword(req.body?.password, school.id)) return loginFailed(req, res, "학교 비밀번호가 올바르지 않습니다.");
    return loginResponse(req, res, { role: "teacher", accountId: null, name: `${school.schoolName} 교사(공용)`, schoolId: school.id });
  }));

  app.post("/api/staff/logout", (req, res) => {
    staffSessions.revoke(readSessionToken(req));
    clearSessionCookies(res);
    return res.json({ ok: true });
  });

  /** 개인 계정 사용자가 자기 비밀번호를 바꾼다. 다른 기기의 세션은 끝낸다. */
  app.post("/api/staff/me/password", loginGuard(async (req, res) => {
    const session = sessionOf(req);
    if (!session) return safeError(res, 401, "로그인이 필요합니다.");
    if (!session.accountId) return safeError(res, 400, "공용 계정의 비밀번호는 환경변수에서 바꿔야 합니다.");
    const problem = passwordError(req.body?.newPassword);
    if (problem) return safeError(res, 400, problem);
    const current = loadStaffAccounts().find((item) => item.id === session.accountId && !item.disabled);
    if (!current) return safeError(res, 404, "계정을 찾을 수 없습니다.");
    const valid = typeof req.body?.currentPassword === "string" && await bcrypt.compare(req.body.currentPassword, current.passwordHash).catch(() => false);
    if (!valid) return loginFailed(req, res, "현재 비밀번호가 올바르지 않습니다.");
    const passwordHash = await bcrypt.hash(req.body.newPassword, 12);
    try {
      await withAccountsLock(async () => {
        const list = loadStaffAccounts();
        const account = list.find((item) => item.id === session.accountId);
        if (!account) throw new Error("account missing");
        account.passwordHash = passwordHash;
        account.updatedAt = new Date().toISOString();
        await saveStaffAccounts(list);
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    staffSessions.revokeAccount(session.accountId, readSessionToken(req));
    audit(session, "account.password_change", current.username);
    return res.json({ ok: true });
  }));

  /** 관리자가 아닌 상태로 남지 않도록, 켜진 관리자(총괄 포함)가 하나도 없게 되는 변경은 막는다. */
  function leavesNoAdmin(list: StaffAccount[]): boolean {
    return !isStaffPasswordConfigured() && !list.some((item) => isAdminRole(item.role) && !item.disabled);
  }

  /** 화면에서 직접 줄 수 있는 역할. 총괄은 지정·넘기기(/owner)로만 정한다. */
  function parseRole(value: unknown): StaffRole | null {
    return value === "admin" || value === "staff" || value === "teacher" ? value : null;
  }

  function manageDeniedMessage(target: StaffAccount): string {
    return target.role === "owner"
      ? "총괄 계정은 다른 사람이 바꾸거나 끄거나 지울 수 없습니다. 총괄 본인은 '내 비밀번호'에서 비밀번호를 바꿀 수 있습니다."
      : "관리자 계정은 총괄만 바꿀 수 있습니다.";
  }

  /**
   * 운영 기록 (관리자). 최근 것부터 보여 준다. category 로 거르고, before(시각)로 이전 기록을 이어 받는다.
   */
  app.get("/api/staff/audit", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const category = typeof req.query.category === "string" ? req.query.category : "all";
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const before = typeof req.query.before === "string" ? req.query.before : null;
    let list = loadAudit();
    if (["login", "account", "report", "backup", "etc"].includes(category)) list = list.filter((entry) => auditCategory(entry.action) === (category as AuditCategory));
    if (before) list = list.filter((entry) => entry.at < before);
    // 저장이 막혀 있으면 화면에 이유와 고치는 방법을 함께 보여 준다. 저장소 응답 원문은 관리자에게만 간다.
    const saveProblem = auditSaveStatus();
    return res.json({ ok: true, data: list.slice(0, limit), hasMore: list.length > limit, saveProblem });
  });

  /** 계정 목록 (관리자). 교사 계정의 학교를 고를 수 있도록 지원 학교 목록도 함께 준다. */
  app.get("/api/staff/accounts", (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    const list = loadStaffAccounts();
    return res.json({
      ok: true,
      data: list.map(publicAccount),
      masterConfigured: isStaffPasswordConfigured(),
      ownerExists: hasOwner(list),
      // 화면이 보여 줄 버튼을 고를 수 있도록 지금 로그인한 사람의 역할을 알려 준다. 실제 권한은 서버가 다시 확인한다.
      viewer: { role: session.role, accountId: session.accountId },
      schools: loadSchools().map(({ id, schoolName }) => ({ id, schoolName })),
    });
  });

  app.post("/api/staff/accounts", async (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    const body = req.body || {};
    const username = normalizeUsername(body.username);
    const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
    const role = parseRole(body.role);
    const problem = usernameError(username) || displayNameError(displayName) || (role ? null : "역할을 선택해주세요.") || passwordError(body.password);
    if (problem) return safeError(res, 400, problem);
    const schoolId = role === "teacher" ? findSchool(body.schoolId)?.id ?? null : null;
    if (role === "teacher" && !schoolId) return safeError(res, 400, "교사 계정은 소속 학교를 선택해주세요.");

    const passwordHash = await bcrypt.hash(body.password, 12);
    const now = new Date().toISOString();
    const account: StaffAccount = { id: newAccountId(), username, displayName, role: role as StaffRole, schoolId, passwordHash, disabled: false, createdAt: now, updatedAt: now, lastLoginAt: null };
    try {
      const created = await withAccountsLock(async () => {
        const list = loadStaffAccounts();
        if (!assignableRoles(session.role, hasOwner(list)).includes(account.role)) return 403;
        if (list.some((item) => item.username === username)) return 409;
        await saveStaffAccounts([...list, account]);
        return "ok";
      });
      if (created === 403) return safeError(res, 403, "관리자 계정은 총괄만 만들 수 있습니다.");
      if (created === 409) return safeError(res, 409, "이미 사용 중인 아이디입니다.");
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    audit(session, "account.create", account.username, `${account.displayName} · ${ROLE_LABEL[account.role]}${account.schoolId ? ` · ${findSchool(account.schoolId)?.schoolName ?? account.schoolId}` : ""}`);
    return res.status(201).json({ ok: true, data: publicAccount(account) });
  });

  /** 계정 수정 — 이름·역할·소속 학교·비밀번호 재설정·사용 중지 */
  app.patch("/api/staff/accounts/:id", async (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const body = req.body || {};
    const displayName = typeof body.displayName === "string" ? body.displayName.trim() : undefined;
    const role = body.role === undefined ? undefined : parseRole(body.role);
    const disabled = typeof body.disabled === "boolean" ? body.disabled : undefined;
    const password = body.password === undefined || body.password === "" ? undefined : body.password;
    const problem = (displayName !== undefined ? displayNameError(displayName) : null)
      || (role === null ? "역할이 올바르지 않습니다." : null)
      || (password !== undefined ? passwordError(password) : null);
    if (problem) return safeError(res, 400, problem);
    if (req.params.id === admin.accountId && (disabled === true || (role && role !== "admin"))) {
      return safeError(res, 400, "지금 로그인한 자기 계정은 끄거나 관리자 권한을 뺄 수 없습니다.");
    }
    const passwordHash = password !== undefined ? await bcrypt.hash(password, 12) : undefined;

    let result: { error: number; message: string } | { account: StaffAccount; endSessions: boolean; changes: Array<[AuditAction, string | null]> };
    try {
      result = await withAccountsLock(async () => {
        const list = loadStaffAccounts();
        const account = list.find((item) => item.id === req.params.id);
        if (!account) return { error: 404, message: "계정을 찾을 수 없습니다." };
        const before = { ...account };
        const ownerExists = hasOwner(list);
        if (!canManageAccount(admin.role, account, ownerExists)) return { error: 403, message: manageDeniedMessage(account) };
        if (role && role !== account.role && !assignableRoles(admin.role, ownerExists).includes(role)) {
          return { error: 403, message: "관리자 역할은 총괄만 줄 수 있습니다." };
        }
        const nextRole = role ?? account.role;
        const nextSchoolId = nextRole === "teacher"
          ? (body.schoolId !== undefined ? findSchool(body.schoolId)?.id ?? null : account.schoolId)
          : null;
        if (nextRole === "teacher" && !nextSchoolId) return { error: 400, message: "교사 계정은 소속 학교를 선택해주세요." };
        const endSessions = passwordHash !== undefined || (disabled === true && !account.disabled) || nextRole !== account.role || nextSchoolId !== account.schoolId;
        if (displayName !== undefined) account.displayName = displayName;
        account.role = nextRole;
        account.schoolId = nextSchoolId;
        if (disabled !== undefined) account.disabled = disabled;
        if (passwordHash !== undefined) account.passwordHash = passwordHash;
        account.updatedAt = new Date().toISOString();
        if (leavesNoAdmin(list)) return { error: 400, message: "켜진 관리자 계정이 하나는 있어야 합니다. 다른 관리자 계정을 먼저 만들어주세요." };
        await saveStaffAccounts(list);
        // 운영 기록에 남길 변경 내용
        const changes: Array<[AuditAction, string | null]> = [];
        if (before.disabled !== account.disabled) changes.push([account.disabled ? "account.disable" : "account.enable", null]);
        if (passwordHash !== undefined) changes.push(["account.password_reset", null]);
        const updates = [
          before.displayName !== account.displayName ? `이름 ${before.displayName} → ${account.displayName}` : null,
          before.role !== account.role ? `역할 ${ROLE_LABEL[before.role]} → ${ROLE_LABEL[account.role]}` : null,
          before.schoolId !== account.schoolId && account.schoolId ? `학교 → ${findSchool(account.schoolId)?.schoolName ?? account.schoolId}` : null,
        ].filter(Boolean).join(", ");
        if (updates) changes.push(["account.update", updates]);
        return { account, endSessions, changes };
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    if ("error" in result) return safeError(res, result.error, result.message);
    if (result.endSessions) staffSessions.revokeAccount(result.account.id);
    else staffSessions.renameAccount(result.account.id, result.account.displayName, result.account.role, result.account.schoolId);
    for (const [action, detail] of result.changes) audit(admin, action, result.account.username, detail);
    return res.json({ ok: true, data: publicAccount(result.account) });
  });

  app.delete("/api/staff/accounts/:id", async (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    if (req.params.id === admin.accountId) return safeError(res, 400, "지금 로그인한 자기 계정은 삭제할 수 없습니다.");
    let result: { deleted: StaffAccount } | 404 | 400 | { denied: string };
    try {
      result = await withAccountsLock(async () => {
        const list = loadStaffAccounts();
        const target = list.find((item) => item.id === req.params.id);
        if (!target) return 404;
        if (!canManageAccount(admin.role, target, hasOwner(list))) return { denied: manageDeniedMessage(target) };
        const remaining = list.filter((item) => item.id !== req.params.id);
        if (leavesNoAdmin(remaining)) return 400;
        await saveStaffAccounts(remaining);
        return { deleted: target };
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    if (result === 404) return safeError(res, 404, "계정을 찾을 수 없습니다.");
    if (result === 400) return safeError(res, 400, "켜진 관리자 계정이 하나는 있어야 합니다. 다른 관리자 계정을 먼저 만들어주세요.");
    if ("denied" in result) return safeError(res, 403, result.denied);
    staffSessions.revokeAccount(req.params.id);
    audit(admin, "account.delete", result.deleted.username, `${result.deleted.displayName} · ${ROLE_LABEL[result.deleted.role]}`);
    return res.json({ ok: true });
  });

  /**
   * 총괄 지정·넘기기.
   *  - 총괄이 없으면 관리자(공용 비밀번호 포함) 누구나 한 사람을 처음 총괄로 지정할 수 있다.
   *  - 총괄이 있으면 지금 총괄 본인만 다른 사람에게 넘길 수 있고, 넘긴 사람은 관리자가 된다.
   * 총괄은 학교에 묶이지 않는다. 꺼진 계정은 지정할 수 없다.
   */
  app.post("/api/staff/accounts/:id/owner", async (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    let result: { error: number; message: string } | { owner: StaffAccount; previous: StaffAccount | null };
    try {
      result = await withAccountsLock(async () => {
        const list = loadStaffAccounts();
        const target = list.find((item) => item.id === req.params.id);
        if (!target) return { error: 404, message: "계정을 찾을 수 없습니다." };
        const current = list.find((item) => item.role === "owner") ?? null;
        if (!canAssignOwner(session, current?.id ?? null)) return { error: 403, message: "총괄 자리는 지금 총괄 본인만 넘길 수 있습니다." };
        if (target.role === "owner") return { error: 400, message: "이미 총괄인 계정입니다." };
        if (target.disabled) return { error: 400, message: "사용 중지된 계정은 총괄로 지정할 수 없습니다. 먼저 다시 켜 주세요." };
        const now = new Date().toISOString();
        if (current) {
          current.role = "admin";
          current.updatedAt = now;
        }
        target.role = "owner";
        target.schoolId = null;
        target.updatedAt = now;
        await saveStaffAccounts(list);
        return { owner: target, previous: current };
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    if ("error" in result) return safeError(res, result.error, result.message);
    // 열려 있는 세션의 역할도 바로 바꾼다. 다시 로그인하지 않아도 새 권한이 적용된다.
    staffSessions.renameAccount(result.owner.id, result.owner.displayName, "owner", null);
    if (result.previous) staffSessions.renameAccount(result.previous.id, result.previous.displayName, "admin", null);
    audit(session, result.previous ? "owner.transfer" : "owner.designate", result.owner.username, result.previous ? `${result.previous.displayName} → ${result.owner.displayName}` : result.owner.displayName);
    return res.json({ ok: true, data: publicAccount(result.owner), previousOwner: result.previous ? publicAccount(result.previous) : null });
  });
}
