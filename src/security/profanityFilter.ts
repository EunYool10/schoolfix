/**
 * SchoolFix 욕설/유해 표현 필터 — 프론트엔드와 백엔드가 공유하는 단일 모듈.
 *
 * 설계 원칙
 *  1. 규칙 기반으로만 판단한다. AI에 매번 물어보지 않는다(비용·지연·일관성).
 *  2. text.includes("씨발") 같은 단순 포함 검사를 쓰지 않는다.
 *     "씨 발", "씨.발", "씨-발" 처럼 구분자를 끼워 넣는 우회를 잡아야 하기 때문이다.
 *  3. 구분자 허용은 "금지어 글자 사이"에만 적용한다.
 *     문장 전체에서 공백을 제거하면 "학교를 보지 못했어요" 가
 *     "학교를보지못했어요" 가 되어 정상 문장을 오탐한다.
 *  4. 정상적인 불만·감정 표현은 차단하지 않는다.
 *     "화장실이 미친 듯이 더워요" 는 통과해야 한다.
 *
 * 최종 차단 여부는 반드시 서버(POST /api/reports)에서 결정한다.
 * 프론트엔드 검사는 사용자 편의를 위한 사전 안내일 뿐이다.
 */

export type ProfanityCategory =
  | "severe_profanity" // 심한 욕설
  | "family_insult" // 부모/가족 대상 패드립
  | "sexual" // 노골적인 성적 비속어
  | "severe_insult"; // 심각한 모욕 표현

interface BlockedTerm {
  /** 금지 표현 (글자 사이 구분자는 자동 허용) */
  term: string;
  category: ProfanityCategory;
  /**
   * 정상 단어의 일부로 흔히 쓰이는 표현인지 여부.
   * true 이면 exceptions 에 걸리지 않을 때만 차단한다.
   */
  ambiguous?: boolean;
  /** 이 패턴에 걸리면 정상 표현으로 보고 통과시킨다. */
  exceptions?: RegExp[];
  /** 일치한 곳 바로 뒤가 이 패턴이면 그 자리만 정상 단어로 본다. 같은 글의 다른 자리는 그대로 가린다. */
  normalAfter?: RegExp;
}

/**
 * 금지어 중앙 목록.
 * 같은 수준의 표현을 추가할 때는 이 배열만 수정한다.
 */
const BLOCKED_TERMS: BlockedTerm[] = [
  // --- 심한 욕설 ---
  // "사용 시 발생", "동시발견", "시발점", "작동 시 발열" 은 정상이다. "시발생각", "시발점심" 처럼 욕 뒤에 다른 말이 붙은 것은 가린다.
  { term: "시발", category: "severe_profanity", normalAfter: /^(생(?!각)|견|점(?!심)|역(?!시|겹)|송|표(?!정)|열(?!받)|목)/ },
  { term: "씨발", category: "severe_profanity" },
  { term: "시팔", category: "severe_profanity" },
  { term: "씨팔", category: "severe_profanity" },
  { term: "좆", category: "severe_profanity" },
  { term: "지랄", category: "severe_profanity" },
  { term: "개새끼", category: "severe_profanity" },
  { term: "새끼", category: "severe_profanity", ambiguous: true, exceptions: [/(강아지|고양이|짐승|동물|사자|호랑이)\s*새끼/] },
  {
    term: "꺼져",
    category: "severe_profanity",
    ambiguous: true,
    // "전등이 꺼져 있어요", "컴퓨터가 꺼져서" 처럼 시설 상태를 설명하는 표현은 정상이다.
    exceptions: [/[이가은는도]\s*꺼져/, /꺼져\s*(있|서|버|요|도|가|나)/],
  },
  // --- English profanity (case-insensitive; spaces and punctuation between letters are also caught) ---
  { term: "fuck", category: "severe_profanity" },
  { term: "shit", category: "severe_profanity" },
  { term: "bitch", category: "severe_insult" },
  { term: "asshole", category: "severe_insult" },
  { term: "motherfucker", category: "severe_insult" },

  // --- 심각한 모욕 ---
  { term: "병신", category: "severe_insult" },
  { term: "븅신", category: "severe_insult" },
  { term: "등신", category: "severe_insult" },
  { term: "찐따", category: "severe_insult" },
  { term: "머저리", category: "severe_insult" },

  // --- 패드립 ---
  { term: "니애미", category: "family_insult" },
  { term: "느금마", category: "family_insult" },
  { term: "느그애미", category: "family_insult" },
  { term: "엄마뒤짐", category: "family_insult" },
  { term: "애미뒤", category: "family_insult" },
  { term: "니미", category: "family_insult" },

  // --- 노골적인 성적 비속어 ---
  { term: "섹스", category: "sexual" },
  { term: "sex", category: "sexual" },
  { term: "sexual", category: "sexual" },
  { term: "porn", category: "sexual" },
  { term: "hentai", category: "sexual" },
  { term: "nudes", category: "sexual" },
  { term: "야동", category: "sexual" },
  { term: "포르노", category: "sexual" },
  { term: "딸딸이", category: "sexual" },
  { term: "보빨", category: "sexual" },
  { term: "씹새끼", category: "severe_insult" },
  { term: "씹창", category: "severe_profanity" },
  { term: "후장", category: "sexual" },
  { term: "자위", category: "sexual", ambiguous: true, exceptions: [/자위\s*(대|권|적|하는\s*군|부|수단)/] },
  {
    term: "보지",
    category: "sexual",
    ambiguous: true,
    // "보지 못했다", "보지 마세요", "보지 않아요" 등은 정상 표현이다.
    exceptions: [/보지\s*(못|말|마|않|는|도|를|만|요\b)/],
  },
  {
    term: "자지",
    category: "sexual",
    ambiguous: true,
    // "자지러지다", "(문이) 잠가지지" 등 정상 활용형 제외.
    exceptions: [/자지\s*(러|않|말|마|도|는|만)/, /[가-힣](아|어|여)\s*자지/],
  },
];

/** 금지어 글자 사이에 끼워 넣어 우회하는 데 쓰이는 문자들 */
const SEPARATOR_CLASS = "[\\s.\\-_*~^'\"`|/\\\\+=,:;!?()\\[\\]{}<>]";

/**
 * 글자 사이 공백을 허용하다 보니 단어 경계에 걸리는 경우를 걸러낸다.
 * "아저씨 발", "형광등 신고", "있으니 미끄러워요" 는 앞 단어의 마지막 글자와
 * 다음 단어의 첫 글자가 이어져 금지어처럼 보일 뿐이다.
 * "3시 팔이 아팠어요" 처럼 앞이 숫자인 시각도 마찬가지다.
 * 일치 구간에 공백이 있고 첫 글자가 앞 음절이나 숫자에 붙어 있으면(= 단어 중간에서 시작) 무시한다.
 * "씨 발" 처럼 단어 첫머리에서 시작하는 우회는 그대로 잡힌다.
 */
function spansWordBoundary(text: string, index: number, match: string): boolean {
  return /\s/.test(match) && index > 0 && /[가-힣0-9]/.test(text[index - 1]);
}

/** 금지어와 글자만 겹친 정상 표현인지 */
function isNormalWord(entry: BlockedTerm, text: string, index: number, match: string): boolean {
  return spansWordBoundary(text, index, match) || Boolean(entry.normalAfter?.test(text.slice(index + match.length)));
}

/** 정규식 메타문자 이스케이프 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 안전한 범위의 텍스트 정규화.
 * 한국어 문장을 손상시키지 않는 선에서만 처리한다.
 */
export function normalizeText(input: string): string {
  return input
    .normalize("NFKC") // 전각/호환 문자 정규화
    .toLowerCase()
    .replace(/(.)\1{2,}/g, "$1$1") // 3회 이상 반복 문자 축약 (씨이이이발 -> 씨이발)
    .replace(/\s+/g, " ") // 연속 공백 정리
    .trim();
}

/** 금지어 하나에 대한 "구분자 허용" 정규식을 만든다. */
function buildTermRegex(term: string): RegExp {
  const pattern = term
    .split("")
    .map((ch) => escapeRegExp(ch))
    .join(`${SEPARATOR_CLASS}*`);
  return new RegExp(pattern, "gi");
}

// 모듈 로드 시 1회만 컴파일한다.
const COMPILED = BLOCKED_TERMS.map((t) => ({
  ...t,
  regex: buildTermRegex(t.term),
}));

export interface ProfanityResult {
  blocked: boolean;
  /** 어떤 범주에 걸렸는지 (사용자에게 원문 금지어를 노출하지 않기 위해 범주만 돌려준다) */
  categories: ProfanityCategory[];
}

/**
 * 자모 축약형(ㅆㅂ, ㅄ 등) 검사.
 *
 * 주의: NFKC 정규화는 호환 자모(U+3146 ㅆ)를 한글 자모(U+110A)로 바꾼다.
 * 따라서 두 코드포인트를 모두 매칭해야 한다. 한쪽만 쓰면 정규화 이후 패턴이 맞지 않는다.
 */
const J = {
  s: "[ㅅᄉ]", // ㅅ
  ss: "[ㅆᄊ]", // ㅆ
  b: "[ㅂᄇ]", // ㅂ
  j: "[ㅈᄌ]", // ㅈ
  r: "[ㄹᄅ]", // ㄹ
  bs: "[ㅄᄡ]", // ㅄ
};

/** 뒤에 모음이 붙으면 정상 음절 입력 중일 수 있으므로 제외한다. */
const NOT_VOWEL = "(?![ㅏ-ㅣᅡ-ᅵ])";

const JAMO_PATTERNS: { pattern: RegExp; category: ProfanityCategory }[] = [
  { pattern: new RegExp(`${J.s}\\s*${J.b}${NOT_VOWEL}`), category: "severe_profanity" },
  { pattern: new RegExp(`${J.ss}\\s*${J.b}${NOT_VOWEL}`), category: "severe_profanity" },
  { pattern: new RegExp(J.bs), category: "severe_insult" },
  { pattern: new RegExp(`${J.b}\\s*${J.s}${NOT_VOWEL}`), category: "severe_insult" },
  { pattern: new RegExp(`${J.j}\\s*${J.r}${NOT_VOWEL}`), category: "severe_profanity" },
];

/**
 * 텍스트에 강한 부적절 표현이 포함되어 있는지 검사한다.
 * 어떤 단어에 걸렸는지는 반환하지 않는다(§20 — 사용자에게 금지어 목록을 알려주지 않는다).
 */
export function checkProfanity(input: string | null | undefined): ProfanityResult {
  if (!input || typeof input !== "string") {
    return { blocked: false, categories: [] };
  }

  const normalized = normalizeText(input);
  const found = new Set<ProfanityCategory>();

  for (const entry of COMPILED) {
    const hit = Array.from(normalized.matchAll(entry.regex)).some(
      (m) => !isNormalWord(entry, normalized, m.index ?? 0, m[0])
    );
    if (!hit) continue;

    // 모호한 표현은 예외 패턴에 걸리면 정상으로 본다.
    if (entry.ambiguous && entry.exceptions?.some((ex) => ex.test(normalized))) {
      continue;
    }

    found.add(entry.category);
  }

  for (const j of JAMO_PATTERNS) {
    if (j.pattern.test(normalized)) found.add(j.category);
  }

  return { blocked: found.size > 0, categories: Array.from(found) };
}

/** 마스킹에 쓰는 대체 문자열 */
export const MASK_TOKEN = "####";

export interface MaskResult {
  /** 마스킹이 끝난 텍스트 */
  text: string;
  /** 한 군데라도 바뀌었는지 */
  masked: boolean;
  /** 몇 군데를 가렸는지 */
  count: number;
  categories: ProfanityCategory[];
}

/**
 * 부적절한 표현을 찾아 #### 로 바꾼다.
 *
 * 검사(checkProfanity)와 달리 원문 위에서 직접 치환하므로,
 * 정규화된 문자열이 아니라 사용자가 입력한 원본을 대상으로 한다.
 * 그래야 나머지 문장이 그대로 보존된다.
 *
 * 모호한 표현(보지/자지/새끼 등)은 예외 패턴에 걸리면 건드리지 않는다.
 * "칠판이 잘 보지 못해요" 가 "칠판이 잘 #### 못해요" 가 되면 안 되기 때문이다.
 */
export function maskProfanity(input: string | null | undefined): MaskResult {
  if (!input || typeof input !== "string") {
    return { text: input ?? "", masked: false, count: 0, categories: [] };
  }

  let text = input;
  let count = 0;
  const categories = new Set<ProfanityCategory>();

  for (const entry of COMPILED) {
    // 모호한 표현이 정상 문맥으로 쓰였으면 통째로 건너뛴다.
    if (entry.ambiguous && entry.exceptions?.some((ex) => ex.test(text))) continue;

    entry.regex.lastIndex = 0;
    text = text.replace(entry.regex, (match: string, offset: number, source: string) => {
      if (isNormalWord(entry, source, offset, match)) return match;
      count += 1;
      categories.add(entry.category);
      return MASK_TOKEN;
    });
  }

  for (const j of JAMO_PATTERNS) {
    const re = new RegExp(j.pattern.source, "g");
    text = text.replace(re, () => {
      count += 1;
      categories.add(j.category);
      return MASK_TOKEN;
    });
  }

  return { text, masked: count > 0, count, categories: Array.from(categories) };
}

/**
 * AI 오탐 방어 목록.
 * 학교 신고에서 정상적으로 쓰이는 강조·불만 표현이라 절대 가리지 않는다.
 */
const BENIGN_TERMS = [
  "미친", "미쳤", "짜증", "최악", "진짜", "너무", "엄청", "정말",
  "더러", "심각", "불편", "고장", "위험", "무섭", "답답", "끔찍",
];

/**
 * AI 가 추가로 찾아낸 표현을 마스킹한다.
 *
 * 규칙 기반 목록에 없는 신조어나 변형은 AI 가 잡아내고,
 * 실제 치환은 여기서 서버가 수행한다.
 * AI 에게 치환된 문장을 그대로 받아 쓰지 않는 이유는,
 * 모델이 원문을 임의로 바꿔 쓸 수 있어 신고 내용이 훼손될 수 있기 때문이다.
 */
export function maskTerms(input: string, terms: string[]): MaskResult {
  if (!input || terms.length === 0) return { text: input ?? "", masked: false, count: 0, categories: [] };

  let text = input;
  let count = 0;

  // 긴 표현부터 치환해야 짧은 표현이 먼저 잘려 어긋나지 않는다.
  for (const term of [...terms].sort((a, b) => b.length - a.length)) {
    const t = term.trim();
    if (t.length < 2 || t.length > 40) continue; // 너무 짧거나 문장 전체를 지우려는 경우 무시
    if (t === MASK_TOKEN) continue;

    // AI 가 일반 표현을 부적절하다고 잘못 짚는 경우가 있다.
    // "미친 듯이 덥다" 의 "미친" 이 가려지면 신고 내용이 훼손되므로,
    // 정상적으로 쓰이는 강조·감정 표현은 서버에서 한 번 더 거른다.
    if (BENIGN_TERMS.some((b) => t === b || b.includes(t))) continue;

    const re = new RegExp(escapeRegExp(t), "gi");
    text = text.replace(re, () => {
      count += 1;
      return MASK_TOKEN;
    });
  }

  return { text, masked: count > 0, count, categories: count > 0 ? ["severe_profanity"] : [] };
}
