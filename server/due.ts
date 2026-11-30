// 对话中的时间表达解析：把「明天下午」「周五」「3 号」等说法转换成本地 ISO 时间。
// 只解析、不修改文本；是否把命中表达从标题里剥离由调用方决定。

export interface DueMatch {
  /** 本地 ISO 时间，例如 2026-12-01T15:00:00 */
  dueAt: string;
  /** 命中的原文表达，按出现顺序排列，用于从标题剥离 */
  phrases: string[];
}

const WEEKDAYS: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

// 「号」后面紧跟这些字时，说明它是编号而不是日期（如「3 号会议室」）。
const LABEL_SUFFIX = "会办餐门厅室房楼场层床位桌椅柜车号线期版次章页间";

export function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function toIsoLocal(date: Date, hour: number, minute: number): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(hour)}:${pad(minute)}:00`;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number): Date {
  const next = startOfDay(date);
  next.setDate(next.getDate() + days);
  return next;
}

function nextMonday(now: Date): Date {
  const offset = (8 - startOfDay(now).getDay()) % 7 || 7;
  return addDays(now, offset);
}

function matchDate(text: string, now: Date): { date: Date; phrase: string } | null {
  const today = startOfDay(now);

  const relative = text.match(/大后天|后天|明天|明日|今天|今日/);
  if (relative) {
    const word = relative[0];
    const days =
      word === "大后天" ? 3 : word === "后天" ? 2 : word === "明天" || word === "明日" ? 1 : 0;
    return { date: addDays(now, days), phrase: word };
  }

  const nextWeek = text.match(/下(?:个)?(?:周|星期|礼拜)([一二三四五六日天])/);
  if (nextWeek) {
    return { date: addDays(nextMonday(now), WEEKDAYS[nextWeek[1]] - 1), phrase: nextWeek[0] };
  }

  const weekday = text.match(/(?:周|星期|礼拜)([一二三四五六日天])/);
  if (weekday) {
    const target = WEEKDAYS[weekday[1]];
    const diff = weekday[1] === undefined ? 0 : (target - today.getDay() + 7) % 7;
    return { date: addDays(now, diff), phrase: weekday[0] };
  }

  const monthDay = text.match(/(\d{1,2})月(\d{1,2})[号日]?/);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const date = new Date(now.getFullYear(), month - 1, day);
      if (date < today) date.setFullYear(date.getFullYear() + 1);
      return { date, phrase: monthDay[0] };
    }
  }

  const dayOnly = text.match(/(\d{1,2})[号日](?!\d)/);
  if (dayOnly) {
    const start = dayOnly.index ?? 0;
    const after = text.slice(start + dayOnly[0].length, start + dayOnly[0].length + 1);
    // 句尾或后接动词才算日期；后接「会议室」这类名词时宁可不剥也不错剥。
    if (!after || !LABEL_SUFFIX.includes(after)) {
      const day = Number(dayOnly[1]);
      if (day >= 1 && day <= 31) {
        const date = new Date(now.getFullYear(), now.getMonth(), day);
        if (date < today) date.setMonth(date.getMonth() + 1);
        return { date, phrase: dayOnly[0] };
      }
    }
  }

  const monthEnd = text.match(/月底/);
  if (monthEnd) {
    return { date: new Date(now.getFullYear(), now.getMonth() + 1, 0), phrase: monthEnd[0] };
  }

  return null;
}

function matchTime(text: string): { hour: number; minute: number; phrase: string } | null {
  const clock = text.match(/(\d{1,2}):(\d{2})/);
  if (clock) {
    return { hour: Number(clock[1]), minute: Number(clock[2]), phrase: clock[0] };
  }

  const point = text.match(
    /(上午|下午|傍晚|晚上|夜里|凌晨|早上|早晨|中午)?(\d{1,2})点(半|\d{1,2}\s*分?)?/,
  );
  if (point) {
    const period = point[1];
    let hour = Number(point[2]);
    if (hour > 24) return null;
    const minute = point[3] === "半" ? 30 : point[3] ? Number(point[3].replace(/\s*分?/, "")) : 0;
    if (
      (period === "下午" || period === "傍晚" || period === "晚上" || period === "夜里") &&
      hour < 12
    )
      hour += 12;
    if (
      (period === "上午" || period === "凌晨" || period === "早上" || period === "早晨") &&
      hour === 12
    )
      hour = 0;
    if (period === "中午" && hour < 12) hour += 12;
    return { hour, minute, phrase: point[0] };
  }

  const rough = text.match(/早上|早晨|上午|中午|下午|傍晚|晚上|夜里|凌晨/);
  if (rough) {
    const defaults: Record<string, [number, number]> = {
      早上: [8, 0],
      早晨: [8, 0],
      上午: [10, 0],
      中午: [12, 0],
      下午: [15, 0],
      傍晚: [18, 0],
      晚上: [20, 0],
      夜里: [22, 0],
      凌晨: [6, 0],
    };
    const [hour, minute] = defaults[rough[0]];
    return { hour, minute, phrase: rough[0] };
  }

  return null;
}

/** 解析文本中的时间表达；解析不到返回 null。 */
export function parseDue(text: string, now: Date = new Date()): DueMatch | null {
  const date = matchDate(text, now);
  const time = matchTime(text);

  if (date) {
    const hour = time ? time.hour : 23;
    const minute = time ? time.minute : 59;
    return {
      dueAt: toIsoLocal(date.date, hour, minute),
      phrases: time ? [date.phrase, time.phrase] : [date.phrase],
    };
  }

  if (time) {
    // 只有时间表达：按今天算，用用户说出的时刻（不因为已过而顺延，避免猜错日期）。
    return { dueAt: toIsoLocal(startOfDay(now), time.hour, time.minute), phrases: [time.phrase] };
  }

  return null;
}

/** 从标题里按序剥离已解析出的时间表达。 */
export function stripPhrases(text: string, phrases: string[]): string {
  let result = text;
  for (const phrase of phrases) {
    result = result.replaceAll(phrase, "");
  }
  return result;
}
