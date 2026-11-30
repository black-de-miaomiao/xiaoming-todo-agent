// 中文对话的意图识别：纯函数，不依赖任务存储，便于单测。
// 规则优先，覆盖高频说法；识别不了的由上层走模型兜底。

import { parseDue, stripPhrases } from "./due.ts";

export type Priority = "high";
export type Workload = "small" | "large";
export type ListFilter = "all" | "open" | "done" | "today";

export type Intent =
  | { kind: "add"; title: string; dueAt?: string; priority?: Priority; workload?: Workload }
  | { kind: "complete"; query: string }
  | { kind: "delete"; query: string }
  | { kind: "list"; filter: ListFilter }
  | { kind: "chat" };

// 长词优先，避免「记一下」抢先于「帮我记一下」命中。
const ADD_TRIGGERS = [
  "帮我记一下",
  "再记一条",
  "再记一下",
  "记一下",
  "记一个",
  "记一笔",
  "记下",
  "记一条",
  "记个",
  "提醒我",
  "添加到",
  "加入到",
  "加入待办",
  "加到清单",
  "添加",
  "新增",
  "加一条",
  "加一个",
];

const COMPLETE_TRIGGERS = [
  "标记为已完成",
  "标记完成",
  "标记为完成",
  "完成了",
  "做完了",
  "搞定了",
  "弄好了",
  "洗好了",
  "买好了",
  "买了",
  "写完了",
  "结束了",
  "干完了",
  "交了",
  "做完",
  "搞定",
  "弄好",
  "洗完",
  "买好",
  "写好",
  "完成",
];

const DELETE_TRIGGERS = ["删掉", "删除", "去掉", "不用了", "取消了", "清掉"];

// 强清单信号：出现即视为查看清单（除非同句在新增）。
const LIST_STRONG = [
  "有哪些",
  "有什么",
  "都有啥",
  "我的清单",
  "待办清单",
  "任务列表",
  "看看清单",
  "查看清单",
  "清单里",
  "念给我听",
];
const LIST_WEAK = ["待办", "任务", "清单", "列表", "看看", "查看"];

// 提取目标关键词时统一去掉的虚词。
const REMOVABLE = ["把", "给我", "请", "这条", "这个", "那条", "那个", "这件事", "那件事"];
const GENERIC_TARGETS = [
  "任务",
  "待办",
  "这个",
  "那个",
  "它",
  "这条",
  "那条",
  "这件事",
  "那件事",
  "事情",
  "所有",
  "全部",
];
const TAIL_NOISE = "吧呢啊呀嘛了哈噢哦喔很太蛮挺超";

const PRIORITY_WORDS = ["高优先级", "优先级高", "很紧急", "紧急", "加急", "优先", "很重要", "重要"];
const WORKLOAD_SMALL_WORDS = ["随手", "小任务", "小事", "顺手", "很快", "几分钟"];
const WORKLOAD_LARGE_WORDS = ["大任务", "费时间", "很花时间", "耗时"];

/** 去掉空白与标点（含句中标点），得到紧凑文本。 */
export function normalize(text: string): string {
  return text.replace(/\s+/g, "").replace(/[，。！？、；;,.!?~…:：]/g, "");
}

function cleanTitle(raw: string): string {
  let title = normalize(raw);
  title = title.replace(/^(?:一下|一个|一条|个|条)/, "");
  title = title.replace(/^(?:新任务|新待办|的事项|的事情)/, "");
  // 时间表达被剥离后可能留下「的」，如「的取件」→「取件」。
  title = title.replace(/^的/, "");
  title = title.replace(/(?:这条|这个|那条|那个|这件事|那件事)$/, "");
  title = title.replace(new RegExp(`[${TAIL_NOISE}]+$`), "");
  return title;
}

function findTrigger(
  text: string,
  triggers: string[],
  skipBefore = "",
): { word: string; index: number } | null {
  let best: { word: string; index: number } | null = null;
  for (const word of triggers) {
    const index = text.indexOf(word);
    if (index < 0) continue;
    // 「没完成/未完成/已完成」里的「完成」是状态描述，不是完成动作。
    if (skipBefore && index > 0 && skipBefore.includes(text[index - 1])) continue;
    if (!best || index < best.index || (index === best.index && word.length > best.word.length)) {
      best = { word, index };
    }
  }
  return best;
}

function targetQuery(text: string, triggers: string[]): string {
  let query = text;
  for (const word of [...triggers, ...REMOVABLE]) {
    query = query.replaceAll(word, "");
  }
  query = cleanTitle(query);
  return GENERIC_TARGETS.includes(query) ? "" : query;
}

function listFilter(text: string): ListFilter {
  if (text.includes("今天") || text.includes("到期") || text.includes("截止")) return "today";
  if (
    text.includes("没完成") ||
    text.includes("未完成") ||
    text.includes("待办中") ||
    text.includes("还没")
  )
    return "open";
  if (text.includes("已完成") || text.includes("完成了") || text.includes("搞定的")) return "done";
  return "all";
}

interface TaskFields {
  title: string;
  dueAt?: string;
  priority?: Priority;
  workload?: Workload;
}

function extractFields(rawTitle: string, now: Date): TaskFields {
  let title = cleanTitle(rawTitle);
  let priority: Priority | undefined;
  let workload: Workload | undefined;

  for (const word of PRIORITY_WORDS) {
    if (title.includes(word)) {
      priority = "high";
      title = title.replaceAll(word, "");
    }
  }
  for (const word of WORKLOAD_SMALL_WORDS) {
    if (title.includes(word)) {
      workload = "small";
      title = title.replaceAll(word, "");
    }
  }
  for (const word of WORKLOAD_LARGE_WORDS) {
    if (title.includes(word)) {
      workload = "large";
      title = title.replaceAll(word, "");
    }
  }

  const due = parseDue(title, now);
  if (due) {
    title = cleanTitle(stripPhrases(title, due.phrases));
    return { title, dueAt: due.dueAt, priority, workload };
  }
  return { title: cleanTitle(title), priority, workload };
}

/** 把一条用户消息解析成一个意图。 */
export function parseIntent(message: string, now: Date = new Date()): Intent {
  const text = normalize(message);
  if (!text) return { kind: "chat" };

  const add = findTrigger(text, ADD_TRIGGERS);
  if (!add && LIST_STRONG.some((word) => text.includes(word))) {
    return { kind: "list", filter: listFilter(text) };
  }

  if (add) {
    const fields = extractFields(text.slice(add.index + add.word.length), now);
    return fields.title ? { kind: "add", ...fields } : { kind: "chat" };
  }

  const complete = findTrigger(text, COMPLETE_TRIGGERS, "没未已别");
  if (complete) {
    return { kind: "complete", query: targetQuery(text, COMPLETE_TRIGGERS) };
  }

  const remove = findTrigger(text, DELETE_TRIGGERS);
  if (remove) {
    return { kind: "delete", query: targetQuery(text, DELETE_TRIGGERS) };
  }

  if (LIST_WEAK.some((word) => text.includes(word))) {
    return { kind: "list", filter: listFilter(text) };
  }

  return { kind: "chat" };
}

/** 一条消息被分隔符切成多段且每段都是新增时，返回多段意图，否则返回 null。 */
export function parseMultiAdd(message: string, now: Date = new Date()): Intent[] | null {
  // 逗号/分号/句号等标点，以及「再」后接记录类动词时（保护「再见」不被拆开）。
  const segments = message
    .split(/[，。！？、；;,.!?~…:：\n]+|再(?=[记提添加新])/)
    .map((part) => normalize(part))
    .filter(Boolean);
  if (segments.length < 2) return null;
  const intents = segments.map((segment) => parseIntent(segment, now));
  return intents.every((intent) => intent.kind === "add") ? intents : null;
}

export interface MatchCandidate {
  id: string;
  title: string;
  /** 创建顺序，用于平分时取更早的任务 */
  index: number;
}

function bigrams(text: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < text.length - 1; i += 1) {
    set.add(text.slice(i, i + 2));
  }
  if (set.size === 0) set.add(text);
  return set;
}

function dice(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const item of a) {
    if (b.has(item)) shared += 1;
  }
  if (shared === 0) return 0;
  return (2 * shared) / (a.size + b.size);
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  // 互相包含子串视为完全匹配，否则按字符二元组 Dice 系数打分。
  if (a === b || a.includes(b) || b.includes(a)) return 1;
  return dice(bigrams(a), bigrams(b));
}

/** 在候选任务里找与关键词最匹配的一条；得分低于阈值视为没找到。 */
export function fuzzyMatch(query: string, candidates: MatchCandidate[]): MatchCandidate | null {
  if (!query || candidates.length === 0) return null;
  let best: MatchCandidate | null = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    const score = similarity(query, candidate.title);
    if (!best || score > bestScore || (score === bestScore && candidate.index < best.index)) {
      best = candidate;
      bestScore = score;
    }
  }
  return bestScore >= 0.5 ? best : null;
}
