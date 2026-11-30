// 小明智能体：接收对话历史，返回本轮回复。
// 规则引擎（server/intent.ts）优先，模型只作为规则未命中时的兜底；
// 无论模型是否可用、是否出错，基础功能都不受影响。

import type { ChatMessage } from "../shared/chat.ts";
import { fuzzyMatch, parseIntent, parseMultiAdd, type Intent, type ListFilter } from "./intent.ts";
import { getModelClient, model as modelName } from "./model.ts";
import { pad } from "./due.ts";
import type { TaskStore } from "./task-store.ts";

export interface ClassifierResult {
  intent: "add" | "complete" | "delete" | "list" | "chat";
  title?: string;
  query?: string;
  dueAt?: string;
  priority?: string;
  workload?: string;
}

/** 模型意图识别器：输入用户消息与当前未完成标题，输出结构化意图；失败返回 null。 */
export type Classifier = (
  message: string,
  openTitles: string[],
) => Promise<ClassifierResult | null>;

export interface AgentOptions {
  /** 注入模型识别器，便于测试；默认使用 DeepSeek */
  classify?: Classifier;
  /** 注入「现在」，便于测试时间相关用例 */
  now?: () => Date;
}

const SYSTEM_PROMPT = [
  "你是待办清单智能体「小明」的意图识别器。根据用户消息和当前未完成待办，只返回 JSON，不要输出其他内容。",
  "intent 取值：add（新增待办，title 为任务标题，可附 dueAt/priority/workload）、complete（标记完成，query 为任务关键词）、delete（删除，query 为任务关键词）、list（查看清单）、chat（闲聊或无法识别）。",
  "要求：不要编造任务；query 优先取用户提到的任务关键词；无法判断时返回 chat。",
].join("\n");

const CLASSIFIER_INTENTS = ["add", "complete", "delete", "list", "chat"];

const defaultClassifier: Classifier = async (message, openTitles) => {
  const client = getModelClient();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("模型响应超时")), 10000);
  });
  try {
    const completion = await Promise.race([
      client.chat.completions.create({
        model: modelName,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: `当前未完成待办：${openTitles.length > 0 ? openTitles.join("、") : "（空）"}\n用户消息：${message}`,
          },
        ],
      }),
      timeout,
    ]);
    const content = completion.choices[0]?.message?.content;
    if (!content) return null;
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed !== "object" || parsed === null) return null;
    const result = parsed as ClassifierResult;
    return CLASSIFIER_INTENTS.includes(result.intent) ? result : null;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

function formatDue(iso: string): string {
  const matched = iso.match(/^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/);
  if (!matched) return iso;
  const short = iso.slice(5, 10);
  return matched[1] === "23:59" ? `${short} 截止` : `${short} ${matched[1]}`;
}

interface TaskBadge {
  dueAt?: unknown;
  priority?: unknown;
  workload?: unknown;
  // 索引签名避免弱类型报错：Task 上还有 looseObject 保留的未知字段。
  [key: string]: unknown;
}

function describeExtras(task: TaskBadge): string {
  const parts: string[] = [];
  if (typeof task.dueAt === "string") parts.push(`📅 ${formatDue(task.dueAt)}`);
  if (task.priority === "high") parts.push("高优");
  if (task.workload === "small") parts.push("顺手");
  if (task.workload === "large") parts.push("费时");
  return parts.length > 0 ? `（${parts.join(" · ")}）` : "";
}

export function createAgent(tasks: TaskStore, options: AgentOptions = {}) {
  const now = options.now ?? (() => new Date());
  const classify = options.classify ?? defaultClassifier;

  function openTasks() {
    return tasks.list().filter((task) => !task.done);
  }

  function welcome(): string {
    return "你好，欢迎使用小明智能体";
  }

  function chatReply(): string {
    const open = openTasks();
    const overview =
      open.length > 0
        ? `你现在有 ${open.length} 项待办，说「看看清单」我念给你听。`
        : "清单现在是空的，随时可以开张。";
    return `我是小明，你的待办小助手。可以跟我说：「帮我记一下买牛奶」「牛奶买好了」「看看我的清单」。${overview}`;
  }

  function addTask(title: string, dueAt?: string, priority?: string, workload?: string): string {
    const clean = title.trim();
    if (!clean) return "想记点什么？跟我说「帮我记一下」加待办。";
    const task = tasks.create(clean, {
      dueAt: typeof dueAt === "string" ? dueAt : undefined,
      priority: priority === "high" ? "high" : undefined,
      workload: workload === "small" || workload === "large" ? workload : undefined,
    });
    const open = openTasks().length;
    return `好的，已把「${task.title}」加入清单 ✅${describeExtras(task)}\n当前还有 ${open} 项待办。`;
  }

  function completeTask(query: string): string {
    const open = openTasks();
    const candidates = open.map((task, index) => ({ id: task.id, title: task.title, index }));
    const target = query
      ? fuzzyMatch(query, candidates)
      : open.length === 1
        ? { id: open[0].id, title: open[0].title, index: 0 }
        : null;

    if (!target) {
      const hint =
        open.length > 0
          ? `当前待办：${open.map((task, i) => `${i + 1}. ${task.title}`).join("；")}。`
          : "当前没有待办。";
      return `没找到${query ? `和「${query}」匹配的待办` : "要标记完成的待办"}。${hint}`;
    }

    tasks.update(target.id, { done: true });
    const rest = openTasks();
    const restText =
      rest.length > 0
        ? `还剩 ${rest.length} 项待办：${rest.map((task) => task.title).join("、")}。`
        : "所有待办都完成啦，真厉害！🎉";
    return `太棒了！「${target.title}」已完成 ✅\n${restText}`;
  }

  function deleteTask(query: string): string {
    const candidates = tasks
      .list()
      .map((task, index) => ({ id: task.id, title: task.title, index }));
    const target = query ? fuzzyMatch(query, candidates) : null;
    if (!target) {
      return `没找到${query ? `可删除的「${query}」` : "要删除的待办"}，可以说「看看清单」确认一下标题。`;
    }
    tasks.remove(target.id);
    return `已删掉「${target.title}」🗑`;
  }

  function listTasks(filter: ListFilter): string {
    const today = now();
    const todayKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const all = tasks.list();

    let items = all;
    let header = "待办清单";
    if (filter === "open") items = all.filter((task) => !task.done);
    if (filter === "done") items = all.filter((task) => task.done);
    if (filter === "today") {
      items = all.filter(
        (task) => typeof task.dueAt === "string" && task.dueAt.startsWith(todayKey),
      );
      header = "今天到期的任务";
    }

    if (items.length === 0) {
      if (filter === "open") return "没有待办，全部完成啦！🎉";
      if (filter === "done") return "还没有已完成的任务。";
      if (filter === "today") return "今天没有到期的任务。";
      return "清单现在是空的～跟我说「帮我记一下买牛奶」就能添加。";
    }

    const lines = items.map(
      (task, i) => `${i + 1}. ${task.done ? "✅" : "⬜"} ${task.title}${describeExtras(task)}`,
    );
    return `${header}（${items.length} 项）：\n${lines.join("\n")}`;
  }

  function applyIntent(intent: Intent): string {
    switch (intent.kind) {
      case "add":
        return addTask(intent.title, intent.dueAt, intent.priority, intent.workload);
      case "complete":
        return completeTask(intent.query);
      case "delete":
        return deleteTask(intent.query);
      case "list":
        return listTasks(intent.filter);
      default:
        return chatReply();
    }
  }

  function applyClassifierResult(result: ClassifierResult): string {
    switch (result.intent) {
      case "add":
        return addTask(result.title ?? "", result.dueAt, result.priority, result.workload);
      case "complete":
        return completeTask((result.query ?? "").trim());
      case "delete":
        return deleteTask((result.query ?? "").trim());
      case "list":
        return listTasks("all");
      default:
        return chatReply();
    }
  }

  async function handle(message: string): Promise<string> {
    const moment = now();

    const multi = parseMultiAdd(message, moment);
    if (multi) {
      return multi.map((intent) => applyIntent(intent)).join("\n");
    }

    const intent = parseIntent(message, moment);
    if (intent.kind !== "chat") return applyIntent(intent);

    // 规则未命中：注入了分类器或配置了密钥才走模型，没模型或失败就闲聊兜底。
    let result: ClassifierResult | null = null;
    if (options.classify || process.env.DEEPSEEK_API_KEY) {
      try {
        result = await classify(
          message,
          openTasks().map((task) => task.title),
        );
      } catch (error) {
        console.error("模型调用失败，降级为闲聊回复：", error);
      }
    }
    return result ? applyClassifierResult(result) : chatReply();
  }

  async function reply(messages: ChatMessage[]): Promise<string> {
    const latest = messages.at(-1);
    if (!latest || latest.role !== "user") return welcome();
    try {
      return await handle(latest.content);
    } catch (error) {
      console.error("小明处理消息时出错：", error);
      return "小明刚有点头晕，没处理好这句话，麻烦再说一次？";
    }
  }

  return { reply };
}
