/**
 * 학생 알림 (Web Push) — 브라우저 쪽
 *
 * "알림 받기" 를 켜면 서비스 워커(/sw.js)를 등록하고 브라우저 푸시를 구독한 뒤,
 * 구독 정보와 이 기기의 "내 신고" 소유 토큰을 서버에 보낸다. 서버는 그 신고가 바뀌면 이 기기로 알림을 보낸다.
 * 새 신고를 접수하거나 확인 코드로 신고를 불러오면 syncPush 로 토큰 목록을 다시 보낸다.
 */

import { getDeviceToken, loadOwnerTokens } from "./clientTokens";

export interface PushConfig {
  enabled: boolean;
  publicKey: string | null;
}

let configPromise: Promise<PushConfig> | null = null;

export function getPushConfig(): Promise<PushConfig> {
  configPromise ??= fetch("/api/push/config")
    .then((res) => res.json())
    .then((json) => ({ enabled: Boolean(json.enabled && json.publicKey), publicKey: json.publicKey ?? null }))
    .catch(() => ({ enabled: false, publicKey: null }));
  return configPromise;
}

/** 이 브라우저가 웹 푸시를 지원하는지. iPhone 은 홈 화면에 추가한 앱에서만 true 가 된다. */
export function pushSupported(): boolean {
  return typeof window !== "undefined"
    && "serviceWorker" in navigator
    && "PushManager" in window
    && "Notification" in window
    && window.isSecureContext;
}

/** iPhone·iPad 의 일반 Safari 탭인지 (홈 화면에 추가해야 알림을 받을 수 있다) */
export function isIosBrowserTab(): boolean {
  if (typeof navigator === "undefined") return false;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  return ios && !standalone;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  return (await navigator.serviceWorker.getRegistration("/")) ?? null;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registration();
  return reg ? reg.pushManager.getSubscription() : null;
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = `${value}${"=".repeat((4 - (value.length % 4)) % 4)}`.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * 학생 알림을 켰는지 껐는지 이 브라우저에 적어 둔다.
 * 브라우저 구독은 운영진 담당 알림과 함께 쓰므로, 구독이 있다는 것만으로는 학생 알림이 켜졌다고 볼 수 없다.
 */
const STUDENT_PUSH_KEY = "schoolfix_student_push_v1";

function studentPushChoice(): string | null {
  try { return localStorage.getItem(STUDENT_PUSH_KEY); } catch { return null; }
}

function rememberStudentPush(choice: "on" | "off") {
  try { localStorage.setItem(STUDENT_PUSH_KEY, choice); } catch { /* 저장하지 못하면 구독 여부로만 판단한다. */ }
}

async function sendSubscription(subscription: PushSubscription): Promise<void> {
  const res = await fetch("/api/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // 기기 토큰은 "나도 겪었어요" 한 신고가 처리 완료되면 "진짜 고쳐졌나요?" 를 묻는 데 쓴다.
    body: JSON.stringify({ subscription: subscription.toJSON(), tokens: loadOwnerTokens(), deviceToken: getDeviceToken() }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) throw new Error(json.error || "알림을 설정하지 못했습니다.");
}

/** 알림 켜기. 권한을 묻고, 구독을 만들어 서버에 등록한다. */
export async function enablePush(): Promise<void> {
  await sendSubscription(await ensureSubscription());
  rememberStudentPush("on");
}

/**
 * 알림 끄기. 서버에서 지우고 브라우저 구독도 해제한다.
 * 같은 브라우저에서 운영진 담당 알림을 켜 둔 선생님이면 서버 쪽 학생 알림만 지우고 브라우저 구독은 남긴다.
 */
export async function disablePush(): Promise<void> {
  rememberStudentPush("off");
  const subscription = await currentSubscription();
  if (!subscription) return;
  await fetch("/api/push/unsubscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => undefined);
  const staffOn = await fetch("/api/staff/push/status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).then((res) => res.json()).then((json) => Boolean(json?.subscribed)).catch(() => false);
  if (!staffOn) await subscription.unsubscribe();
}

/** 이 기기에서 학생 알림이 켜져 있는지. 선택을 적어 두기 전부터 쓰던 기기는 구독이 있으면 켜진 것으로 본다. */
export async function pushIsOn(): Promise<boolean> {
  try {
    const config = await getPushConfig();
    if (!config.enabled || !pushSupported()) return false;
    return studentPushChoice() !== "off" && Boolean(await currentSubscription()) && Notification.permission === "granted";
  } catch {
    return false;
  }
}

/** 권한을 묻고 이 브라우저의 푸시 구독을 만든다(이미 있으면 그대로 쓴다). */
async function ensureSubscription(): Promise<PushSubscription> {
  const config = await getPushConfig();
  if (!config.enabled || !config.publicKey) throw new Error("이 서비스에서 알림 기능이 아직 설정되지 않았습니다.");
  if (!pushSupported()) throw new Error(isIosBrowserTab() ? "iPhone·iPad 는 이 사이트를 홈 화면에 추가한 뒤 그 앱에서 알림을 켤 수 있습니다." : "이 브라우저는 알림을 지원하지 않습니다.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("알림 권한이 허용되지 않았습니다. 브라우저 설정에서 이 사이트의 알림을 허용해주세요.");
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  return (await reg.pushManager.getSubscription())
    ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(config.publicKey) }));
}

/** 운영진·교사 담당 알림 켜기 — 내 계정이 담당자로 지정되면 이 기기로 알림이 온다. */
export async function enableStaffPush(): Promise<void> {
  // 담당 알림 때문에 처음 만드는 구독이면 학생 알림은 꺼진 것으로 적어 둔다.
  if (!studentPushChoice() && !(await currentSubscription())) rememberStudentPush("off");
  const subscription = await ensureSubscription();
  const res = await fetch("/api/staff/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON() }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) throw new Error(json.error || "알림을 설정하지 못했습니다.");
}

/** 담당 알림 끄기. 같은 브라우저에서 학생 알림도 켜 두었으면 브라우저 구독은 남긴다. */
export async function disableStaffPush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  const res = await fetch("/api/staff/push/unsubscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) throw new Error(json.error || "알림을 끄지 못했습니다.");
  if (!json.kept) await subscription.unsubscribe();
}

/** 이 브라우저가 내 계정의 담당 알림·아침 요약을 받고 있는지. 알림을 쓸 수 없는 환경이면 null */
export async function staffPushStatus(): Promise<{ on: boolean; digest: boolean } | null> {
  try {
    const config = await getPushConfig();
    if (!config.enabled || !pushSupported()) return null;
    const subscription = await currentSubscription();
    if (!subscription || Notification.permission !== "granted") return { on: false, digest: false };
    const res = await fetch("/api/staff/push/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    const json = await res.json().catch(() => ({}));
    return { on: Boolean(res.ok && json.subscribed), digest: Boolean(res.ok && json.digest) };
  } catch {
    return null;
  }
}

/** 아침 요약 켜고 끄기 (담당 알림이 켜진 기기에서) */
export async function setStaffDigest(on: boolean): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) throw new Error("먼저 담당 알림을 켜 주세요.");
  const res = await fetch("/api/staff/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON(), digest: on }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) throw new Error(json.error || "아침 요약 설정을 바꾸지 못했습니다.");
}

/** 지금 상태로 아침 요약을 만들어 내 기기로 보낸다. 요약 문구(할 일이 없으면 null)를 돌려준다. */
export async function previewDigest(): Promise<{ text: string | null; sent: number }> {
  const res = await fetch("/api/staff/push/digest-test", { method: "POST" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) throw new Error(json.error || "요약을 만들지 못했습니다.");
  return { text: json.text ?? null, sent: Number(json.sent) || 0 };
}

/** 알림이 켜져 있으면 지금 가진 소유 토큰으로 다시 등록한다(새로 접수한 신고도 알림을 받도록). */
export async function syncPush(): Promise<void> {
  try {
    if (!(await pushIsOn())) return;
    const subscription = await currentSubscription();
    if (subscription) await sendSubscription(subscription);
  } catch {
    // 알림 갱신 실패는 접수·조회를 막지 않는다.
  }
}
