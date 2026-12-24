/**
 * 신고를 화면에 내보내는 모양 — DB 객체를 그대로 내보내지 않는다 (§13, §55).
 *
 * 누구나 보는 모양, 내 신고, 합쳐진 신고, 운영진·교사 화면용과 공개 통계를 만든다.
 */

import type { SchoolCatalogEntry, StoredReport } from "./types";
import { maskProfanity, maskTerms } from "../src/security/profanityFilter";
import type { RiskAnalysis } from "./api/riskAnalysis";
import type { IncomingPhoto } from "./api/photoStore";
import { verificationCounts } from "./api/reportVerify";
import { type BlockedReporter, activeBlock } from "./api/abuseGuard";
import { findRecurrence, type Recurrence } from "../src/utils/recurrence";
import type { ReportStatistics } from "./api/aiSummary";

/** 화면에 내보내는 사진 목록. 예전 신고의 data URL 사진도 같은 모양으로 맞춘다. */
function publicPhotos(r: StoredReport) {
  const list = (r.photos ?? []).map((photo) => ({ url: `/api/photos/${photo.id}`, name: photo.name ? maskProfanity(photo.name).text : photo.name, size: photo.size }));
  if (r.attachmentUrl) list.push({ url: r.attachmentUrl, name: r.attachmentName ?? null, size: r.attachmentSize ?? 0 });
  return list;
}

/**
 * 화면에 내보내는 위험도 분석. AI 가 찾은 부적절한 표현의 원문 목록(offensive_terms)은 가리는 데만 쓰는 값이라 뺀다.
 * 판단 이유와 되묻는 질문에 그 표현이 인용됐으면 함께 가린다.
 */
function publicRiskAnalysis(analysis: RiskAnalysis | null | undefined) {
  if (!analysis) return null;
  const { offensive_terms: terms, ...rest } = analysis;
  const clean = (text: string) => maskTerms(maskProfanity(text).text, terms ?? []).text;
  return { ...rest, reason: clean(rest.reason ?? ""), follow_up_question: rest.follow_up_question ? clean(rest.follow_up_question) : null };
}

/** 알림에 실을 사진(data URL). 접수 직후에는 받은 바이트를 그대로 쓴다. */
export function photosAsAttachments(photos: IncomingPhoto[]) {
  return photos.map((photo) => ({ dataUrl: `data:${photo.type};base64,${photo.buffer.toString("base64")}`, name: photo.name, size: photo.buffer.length }));
}

function maskedRecurrence(found: Recurrence | null): Recurrence | null {
  return found ? { ...found, title: maskProfanity(found.title).text } : null;
}

// ---------------------------------------------------------------------------
// 통계 — 반드시 실제 DB 에서 계산한다 (§20)
// ---------------------------------------------------------------------------

export function computeStatistics(reports: StoredReport[]): ReportStatistics {
  const byRisk: Record<string, number> = {};
  const byCategory: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  const byLocation: Record<string, number> = {};
  let unanalyzed = 0;

  for (const r of reports) {
    const level = r.riskAnalysis?.risk_level;
    if (level) byRisk[level] = (byRisk[level] || 0) + 1;
    else unanalyzed += 1;

    byCategory[r.category] = (byCategory[r.category] || 0) + 1;
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    byLocation[r.location] = (byLocation[r.location] || 0) + 1;
  }

  return { total: reports.length, byRisk, byCategory, byStatus, byLocation, unanalyzed };
}

export interface ReportViewDeps {
  loadSchools(): SchoolCatalogEntry[];
}

/** 학교 목록은 저장소에서 읽으므로 server.ts 가 넘겨 준다. */
export function createReportViews(deps: ReportViewDeps) {
  const {
    loadSchools,
  } = deps;

  // ---------------------------------------------------------------------------
  // 공개 DTO — DB 객체를 그대로 내보내지 않는다 (§13, §55)
  // ---------------------------------------------------------------------------

  /**
   * 누구나 볼 수 있는 형태.
   * 개인정보와 내부 식별값(ownerTokenHash 등)은 포함하지 않는다.
   *
   * 과거 로그인 기능이 있던 시절의 신고에는 userEmail/userName 이 남아 있을 수 있는데,
   * 이 DTO 는 화이트리스트 방식이라 그런 필드가 자동으로 걸러진다.
   */
  function toPublicReport(r: StoredReport) {
    // 위치 칸도 학생이 직접 적으므로 제목·설명과 똑같이 거른다.
    const masked = (value: string | null | undefined) => (value ? maskProfanity(value).text : null);
    return {
      id: r.id,
      schoolId: r.schoolId ?? "cem-h",
      schoolName: r.schoolName ?? loadSchools()[0]?.schoolName ?? "",
      locationId: r.locationId ?? null,
      locationType: r.locationType ?? r.location,
      buildingName: masked(r.buildingName),
      floor: masked(r.floor),
      department: r.department ?? null,
      grade: r.grade ?? null,
      className: masked(r.className),
      roomName: masked(r.roomName),
      // 저장된 과거 신고에도 필터 적용 전 원문이 남아 있을 수 있으므로
      // 공개 API로 내보낼 때 한 번 더 규칙 기반 필터를 적용한다.
      title: maskProfanity(r.title ?? "").text,
      location: r.location,
      locationDetail: masked(r.locationDetail),
      category: r.category,
      description: maskProfanity(r.description).text,
      status: r.status,
      moderationStatus: r.moderationStatus ?? "approved",
      riskLevel: r.riskAnalysis?.risk_level ?? null,
      riskScore: r.riskAnalysis?.risk_score ?? null,
      riskAnalysis: publicRiskAnalysis(r.riskAnalysis),
      photos: publicPhotos(r),
      resolutionPhotos: (r.resolutionPhotos ?? []).map((photo) => ({ url: `/api/photos/${photo.id}`, name: photo.name, size: photo.size })),
      assignee: r.assignee ?? null,
      plannedDate: r.plannedDate ?? null,
      resolutionNote: r.resolutionNote ?? null,
      // 학교만 보는 신고는 공개 경로로 나가지 않는다. 신고한 학생과 운영진 화면이 표시에 쓴다.
      visibility: r.visibility === "private" ? ("private" as const) : ("public" as const),
      source: r.source ?? null,
      reviewedAt: r.reviewedAt ?? null,
      assignedAt: r.assignedAt ?? null,
      scheduledAt: r.scheduledAt ?? null,
      inProgressAt: r.inProgressAt ?? null,
      completedAt: r.completedAt ?? null,
      meTooCount: (r.meTooHashes?.length ?? 0) + (r.mergedFrom?.length ?? 0),
      noise: r.noise ?? null,
      // 처리 완료된 신고에 공감한 학생들이 남긴 확인 수 (누가 눌렀는지는 내보내지 않는다)
      verification: r.status === "completed" ? verificationCounts(r) : null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  /** "내 신고" — 공개 형태에 신고한 학생만 볼 수 있는 답변·만족도 응답을 더한다. */
  function toMyReport(r: StoredReport) {
    return {
      ...toPublicReport(r),
      isMine: true as const,
      reporterReply: r.reporterReply ?? null,
      reporterReplyAt: r.reporterReplyAt ?? null,
      feedback: r.feedback ?? null,
      // 내가 덧붙인 설명. 사진은 운영진만 열 수 있어 장수만 알려 준다.
      followups: (r.followups ?? []).map((followup) => ({ id: followup.id, at: followup.at, text: followup.text, photoCount: followup.photos.length })),
    };
  }

  /**
   * 다른 신고에 합쳐진 내 신고 — 내가 쓴 내용에 원래 신고의 공개 처리 상황을 붙인다.
   * 원래 신고의 학생 답변·만족도·추가 설명은 그 신고를 한 학생 것이라 넣지 않는다.
   */
  function toMergedMyReport(dup: StoredReport, target: StoredReport) {
    const progress = toPublicReport(target);
    // 합친 뒤에 원래 신고가 "학교만 보기" 로 바뀌었으면 진행 단계만 알려 준다. 제목·메모·사진·담당자는 그 신고의 내용이다.
    const hidden = target.visibility === "private";
    return {
      ...toMyReport(dup),
      status: progress.status,
      assignee: hidden ? null : progress.assignee,
      plannedDate: progress.plannedDate,
      resolutionNote: hidden ? null : progress.resolutionNote,
      resolutionPhotos: hidden ? [] : progress.resolutionPhotos,
      reviewedAt: progress.reviewedAt,
      assignedAt: progress.assignedAt,
      scheduledAt: progress.scheduledAt,
      inProgressAt: progress.inProgressAt,
      completedAt: progress.completedAt,
      meTooCount: progress.meTooCount,
      verification: progress.verification,
      mergedInto: { id: target.id, title: hidden ? null : progress.title },
      updatedAt: target.updatedAt > dup.updatedAt ? target.updatedAt : dup.updatedAt,
    };
  }

  /**
   * 운영진·교사 화면용. 처리에 필요한 내부 정보(이력, 학생 답변, 반복 신고 여부)를 더한다.
   * 기기 해시 원문은 여기서도 내보내지 않는다.
   */
  function toStaffReport(r: StoredReport, all: StoredReport[], blocked: BlockedReporter[]) {
    const sameDevice = r.reporterHash ? all.filter((other) => other.reporterHash === r.reporterHash).length : 0;
    return {
      ...toPublicReport(r),
      moderationReason: r.moderationReason ?? null,
      attachmentName: r.attachmentName ?? null,
      reporterReply: r.reporterReply ?? null,
      reporterReplyAt: r.reporterReplyAt ?? null,
      feedback: r.feedback ?? null,
      followups: (r.followups ?? []).map((followup) => ({
        id: followup.id,
        at: followup.at,
        text: followup.text,
        held: followup.held,
        heldReason: followup.heldReason,
        photos: followup.photos.map((photo) => ({ url: `/api/photos/${photo.id}`, name: photo.name, size: photo.size })),
      })),
      history: r.history ?? [],
      reporter: {
        /** 같은 기기에서 접수된 신고 수 (이 신고 포함). 기기 정보가 없으면 0 */
        deviceReportCount: sameDevice,
        blocked: Boolean(activeBlock(r.reporterHash ?? null, blocked)),
      },
      /** 처리 완료한 지 얼마 안 된 같은 곳의 같은 문제 (recurrence.ts). 다시 고장 난 곳 표시에 쓴다. */
      recurrence: maskedRecurrence(findRecurrence(r, all)),
      /** 운영진·교사끼리만 보는 메모 */
      staffNotes: r.staffNotes ?? [],
      /** 학교 지도에서 직접 고른 위치 (없으면 화면이 장소 이름으로 자동 연결) */
      mapSpotId: r.mapSpotId ?? null,
    };
  }

  return { toPublicReport, toStaffReport, toMergedMyReport, toMyReport };
}

export type ReportViews = ReturnType<typeof createReportViews>;
