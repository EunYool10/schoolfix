import React from "react";
import { Clock, Eye, Hammer, CheckCircle2, UserRound, CalendarClock } from "lucide-react";
import { ReportStatus } from "../types";
import { shortPlannedDate } from "../utils/plannedDate";

interface ReportTimelineProps {
  status: ReportStatus;
  createdAt: string;
  reviewedAt?: string | null;
  assignedAt?: string | null;
  /** 배정된 담당자 이름. 있으면 "담당자 배정" 단계 아래에 보여 준다. */
  assignee?: string | null;
  scheduledAt?: string | null;
  /** 조치 예정일 "YYYY-MM-DD". 있으면 "조치 예정" 단계 아래에 보여 준다. */
  plannedDate?: string | null;
  inProgressAt?: string | null;
  completedAt?: string | null;
}

export function ReportTimeline({
  status,
  createdAt,
  reviewedAt,
  assignedAt,
  assignee,
  scheduledAt,
  plannedDate,
  inProgressAt,
  completedAt,
}: ReportTimelineProps) {
  const steps: {
    key: ReportStatus;
    label: string;
    description: string;
    timestamp?: string | null;
    icon: React.ReactNode;
  }[] = [
    {
      key: "pending",
      label: "접수",
      description: "신고 접수 완료",
      timestamp: createdAt,
      icon: <Clock className="h-4 w-4" />,
    },
    {
      key: "reviewing",
      label: "확인 중",
      description: "담당 부서 현장 확인",
      timestamp: reviewedAt,
      icon: <Eye className="h-4 w-4" />,
    },
    {
      key: "assigned",
      label: "담당자 배정",
      description: "담당자 또는 담당 부서 배정",
      timestamp: assignedAt,
      icon: <UserRound className="h-4 w-4" />,
    },
    {
      key: "scheduled",
      label: "조치 예정",
      description: "점검·보수 일정 수립",
      timestamp: scheduledAt,
      icon: <CalendarClock className="h-4 w-4" />,
    },
    {
      key: "in_progress",
      label: "처리 중",
      description: "시설 보수 및 조치 진행",
      timestamp: inProgressAt,
      icon: <Hammer className="h-4 w-4" />,
    },
    {
      key: "completed",
      label: "처리 완료",
      description: "조치 완료 및 안전 검증",
      timestamp: completedAt,
      icon: <CheckCircle2 className="h-4 w-4" />,
    },
  ];

  const statusOrder: Record<ReportStatus, number> = {
    pending: 0,
    reviewing: 1,
    assigned: 2,
    scheduled: 3,
    in_progress: 4,
    completed: 5,
  };

  const currentLevel = statusOrder[status];

  const formatTime = (iso?: string | null) => {
    if (!iso) return null;
    try {
      const d = new Date(iso);
      return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    } catch {
      return null;
    }
  };

  return (
    <div className="w-full py-2">
      <div className="relative flex items-start justify-between">
        {/* Continuous progress bar background */}
        <div className="absolute left-0 top-[7px] -translate-y-1/2 h-[3px] w-full rounded-full bg-slate-200 z-0" />
        {/* Active progress bar */}
        <div
          className="absolute left-0 top-[7px] -translate-y-1/2 h-[3px] rounded-full bg-blue-500 transition-all duration-300 z-0"
          style={{ width: `${(currentLevel / (steps.length - 1)) * 100}%` }}
        />

        {steps.map((step, idx) => {
          const isPassed = idx <= currentLevel;
          const isCurrent = idx === currentLevel;
          const formatted = formatTime(step.timestamp);
          // 담당자 이름은 배정 단계 아래에, 조치 예정일은 조치 예정 단계 아래에 (완료 전까지) 보여 준다.
          const assigneeName = step.key === "assigned" && isPassed
            ? assignee?.trim()
            : step.key === "scheduled" && plannedDate && status !== "completed" ? `${shortPlannedDate(plannedDate)} 예정` : "";

          return (
            <div
              key={step.key}
              className="relative z-10 flex flex-col items-center text-center px-1"
            >
              <div
                className={`h-3.5 w-3.5 rounded-full border-2 transition-all ${
                  isPassed ? "border-blue-500 bg-blue-500" : "border-slate-300 bg-white"
                } ${isCurrent ? "ring-4 ring-blue-100" : ""}`}
              />

              <div className="mt-2 space-y-0.5 max-w-[80px] sm:max-w-[100px]">
                <p
                  className={`text-[11px] sm:text-xs font-bold leading-tight ${
                    isCurrent
                      ? "text-blue-700"
                      : isPassed
                      ? "text-slate-900"
                      : "text-slate-400"
                  }`}
                >
                  {step.label}
                </p>
                {assigneeName && (
                  <p className="truncate text-[11px] font-semibold text-blue-700" title={assigneeName}>
                    {assigneeName}
                  </p>
                )}
                {formatted ? (
                  <p className="text-[10px] font-mono text-slate-500 font-medium">
                    {formatted}
                  </p>
                ) : !assigneeName && (
                  <p className="text-[10px] text-slate-400 hidden sm:block">
                    {isPassed ? "진행됨" : "대기"}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
