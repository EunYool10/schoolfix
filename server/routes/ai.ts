/**
 * AI 사전 확인(애매한 신고에 질문 1개를 되묻는다)과 공개 AI 요약.
 *
 * 둘 다 DB 에 쓰지 않는다. 사전 확인 대화는 메모리 세션에만 있고, 최종 저장은 POST /api/reports 가 한다.
 */

import { type ClarifySession, getClarifySession, createClarifySession, MAX_CLARIFY_QUESTIONS, analyzeClarity } from "../api/reportClarify";
import { rateLimit, LIMITS, safeError, validateClarifyInput, checkRateLimit } from "../api/serverSecurity";
import { ISSUE_CATEGORIES } from "../../src/types";
import { type AiSummaryResult, type AiReportInput, generateAiSummary } from "../api/aiSummary";
import { computeStatistics } from "../reportViews";
import type { RouteContext } from "./context";

// ---------------------------------------------------------------------------
// AI 요약 (§17 ~ §24)
// ---------------------------------------------------------------------------

let summaryCache: { key: string; result: AiSummaryResult } | null = null;

/** 신고가 바뀌었다 — 공개 AI 요약 캐시를 버린다 */
export function forgetAiSummary() {
  summaryCache = null;
}

export function registerAiRoutes(ctx: RouteContext) {
  const {
    app, findSchool, loadPublicReports,
  } = ctx;

  // ---------------------------------------------------------------------------
  // AI 사전 확인 — 애매한 신고에 질문 1개를 되묻는다 (§8 ~ §15)
  //
  // 이 라우트는 DB 에 아무것도 쓰지 않는다. 대화 상태는 메모리 세션에만 있고,
  // 최종 저장은 POST /api/reports 가 담당한다 (§16).
  // ---------------------------------------------------------------------------

  /** 세션 상태를 그대로 응답 형태로 바꾼다. 응답 조립이 한 곳에만 있도록 모아 둔다. */
  function clarifyResponse(session: ClarifySession, extra: Record<string, unknown> = {}) {
    const verdict = session.verdict;
    return {
      ok: true,
      status: verdict?.status ?? "ready",
      question: verdict?.status === "needs_more_information" ? verdict.question : null,
      missingField: verdict?.status === "needs_more_information" ? verdict.missing_field : null,
      sessionId: session.id,
      turns: session.turns,
      locationDetail: verdict?.location_detail ?? null,
      ...extra,
    };
  }

  app.post("/api/reports/analyze", rateLimit("clarify", LIMITS.clarify), async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    if (req.body.locationId) {
      const entry = school.locations.find((item) => item.id === req.body.locationId);
      if (!entry || entry.type !== req.body.location) return safeError(res, 400, "선택한 세부 위치가 해당 학교의 위치 목록과 일치하지 않습니다.");
    }
    const allowedLocations = school.locationTypes?.map((entry) => entry.type) ?? [...new Set(school.locations.map((entry) => entry.type)), "기타"];
    // 1) 입력 검증 — 신고 등록과 같은 기준 (§22)
    const validation = validateClarifyInput(req.body || {}, allowedLocations, ISSUE_CATEGORIES);
    if (!validation.ok || !validation.value) {
      return safeError(res, 400, validation.error || "입력값이 올바르지 않습니다.");
    }
    const input = validation.value;

    // 2) 세션 확보 — 이어가기면 기존 대화를, 최초면 새로 만든다 (§15)
    let session: ClarifySession;

    if (input.sessionId) {
      const existing = getClarifySession(input.sessionId);
      if (!existing) {
        // 만료된 세션으로 계속 시도하면 답변이 허공으로 사라진다. 다시 시작하도록 알린다.
        return safeError(res, 410, "확인 과정이 만료되었습니다. 신고 내용을 다시 제출해주세요.");
      }
      session = existing;
      if (session.schoolId !== school.id) return safeError(res, 409, "학교가 변경되었습니다. 신고 내용을 다시 확인해주세요.");

      const pendingQuestion = session.verdict?.question;
      if (!pendingQuestion) {
        // 이미 충분하다고 판단이 끝난 세션이다. 답변이 한 번 더 도착해도(더블 클릭 등)
        // 오류로 돌려주면 답변이 실패한 것처럼 보이므로, 현재 상태를 그대로 다시 알려준다.
        if (session.verdict?.status === "ready") {
          return res.json(clarifyResponse(session, { cached: true }));
        }
        return safeError(res, 409, "답변할 질문이 없습니다. 신고 내용을 다시 제출해주세요.");
      }

      // 같은 답변을 다시 보낸 경우 — 직전 판정을 그대로 돌려주고 OpenAI 를 호출하지 않는다 (§21).
      const lastTurn = session.turns[session.turns.length - 1];
      if (lastTurn && lastTurn.answer === input.answer && lastTurn.question === pendingQuestion) {
        return res.json(clarifyResponse(session, { cached: true }));
      }

      session.turns.push({ question: pendingQuestion, answer: input.answer });
    } else {
      session = createClarifySession(input.location, input.category, input.description, school.id);
    }

    // 3) 질문 한도 — 무한 반복으로 접수를 막지 않는다 (§12)
    if (session.turns.length >= MAX_CLARIFY_QUESTIONS) {
      session.verdict = {
        status: "ready",
        question: null,
        missing_field: null,
        location_detail: session.verdict?.location_detail ?? null,
        problem: session.verdict?.problem ?? null,
        model: session.verdict?.model ?? "none",
      };
      return res.json(clarifyResponse(session, { maxTurnsReached: true }));
    }

    // 4) AI 확인. 키가 없거나 호출이 실패하면 접수를 막지 않는다.
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      session.verdict = {
        status: "ready",
        question: null,
        missing_field: null,
        location_detail: null,
        problem: null,
        model: "none",
      };
      return res.json(clarifyResponse(session, { skipped: true }));
    }

    try {
      session.verdict = await analyzeClarity(
        {
          location: session.location,
          category: session.category,
          description: session.baseDescription,
          turns: session.turns,
        },
        apiKey
      );
      return res.json(clarifyResponse(session));
    } catch (err) {
      // 내부 오류·API Key 관련 정보를 사용자에게 노출하지 않는다 (§20).
      console.error("[clarify] 확인 실패:", err instanceof Error ? err.message : err);
      session.verdict = {
        status: "ready",
        question: null,
        missing_field: null,
        location_detail: null,
        problem: null,
        model: "none",
      };
      return res.json(clarifyResponse(session, { skipped: true }));
    }
  });

  app.post("/api/ai/summary", async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const reports = loadPublicReports().filter((report) => report.schoolId === school.id);
    const stats = computeStatistics(reports);

    // 신고가 없으면 OpenAI 를 호출하지 않는다 (§24, §51)
    if (reports.length === 0) {
      return res.json({
        ok: true,
        empty: true,
        stats,
        summary: null,
        message: "현재 분석할 신고 데이터가 없습니다. 신고가 등록되면 AI 요약을 생성할 수 있습니다.",
      });
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return safeError(res, 503, "AI 요약을 생성하지 못했습니다. 잠시 후 다시 시도해주세요.");
    }

    // 동일한 신고 집합에 대해서는 캐시를 재사용한다 (§27 — 비용 남용 방지)
    const cacheKey = `${school.id}:${reports.length}:${reports.map((r) => `${r.id}@${r.updatedAt}`).join("|")}`;
    if (summaryCache && summaryCache.key === cacheKey) {
      return res.json({ ok: true, cached: true, stats, summary: summaryCache.result });
    }

    // Rate Limit 은 실제로 OpenAI 를 호출할 때만 소모한다.
    // 미들웨어로 걸면 캐시 적중(비용 0)도 한도를 깎아,
    // 같은 학교 IP 에서 몇 번만 눌러도 전체 사용자가 막힌다.
    const limit = checkRateLimit("summary", req, LIMITS.aiSummary);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfterSec));
      return res.status(429).json({ ok: false, error: LIMITS.aiSummary.message });
    }

    const aiInput: AiReportInput[] = reports.map((r) => ({
      location: [r.schoolName, r.locationType ?? r.location, r.locationDetail, r.buildingName, r.floor, r.department, r.grade ? `${r.grade}학년` : null, r.className, r.roomName].filter(Boolean).join(" · "),
      category: r.category,
      riskLevel: r.riskAnalysis?.risk_level ?? null,
      status: r.status,
      content: r.description,
      createdAt: r.createdAt,
    }));

    try {
      const summary = await generateAiSummary(aiInput, apiKey);
      summaryCache = { key: cacheKey, result: summary };
      return res.json({ ok: true, cached: false, stats, summary });
    } catch (err) {
      return safeError(
        res,
        502,
        "AI 요약을 생성하지 못했습니다. 잠시 후 다시 시도해주세요.",
        err
      );
    }
  });
}
