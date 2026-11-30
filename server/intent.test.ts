import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDue } from "./due.ts";
import { fuzzyMatch, parseIntent, parseMultiAdd } from "./intent.ts";

// 固定「现在」：2026-11-30（周一）10:00，保证时间用例稳定。
const now = new Date(2026, 10, 30, 10, 0, 0);

function expectAdd(
  message: string,
  expected: { title: string; dueAt?: string; priority?: string; workload?: string },
) {
  const intent = parseIntent(message, now);
  assert.equal(intent.kind, "add", `应识别为 add：${message}`);
  if (intent.kind !== "add") return;
  assert.equal(intent.title, expected.title, message);
  assert.equal(intent.dueAt, expected.dueAt, message);
  assert.equal(intent.priority, expected.priority, message);
  assert.equal(intent.workload, expected.workload, message);
}

test("add：识别多种记录说法并清洗标题", () => {
  expectAdd("帮我记一下买牛奶", { title: "买牛奶" });
  expectAdd("再记一条取快递", { title: "取快递" });
  expectAdd("记一下 交周报", { title: "交周报" });
  expectAdd("提醒我给植物浇水", { title: "给植物浇水" });
  expectAdd("添加一个新任务：预约牙医", { title: "预约牙医" });
  expectAdd("记一下买牛奶吧", { title: "买牛奶" });
});

test("add：解析时间表达并写入 dueAt", () => {
  expectAdd("提醒我明天下午买牛奶", { title: "买牛奶", dueAt: "2026-12-01T15:00:00" });
  expectAdd("记一下周五交报告", { title: "交报告", dueAt: "2026-12-04T23:59:00" });
  expectAdd("记一下今天交报告", { title: "交报告", dueAt: "2026-11-30T23:59:00" });
  expectAdd("记一下12月5日交报告", { title: "交报告", dueAt: "2026-12-05T23:59:00" });
  expectAdd("记一下晚上8点健身", { title: "健身", dueAt: "2026-11-30T20:00:00" });
});

test("add：解析优先级与工作量", () => {
  expectAdd("记一下买牛奶，很紧急", { title: "买牛奶", priority: "high" });
  expectAdd("加一条加急的取件", { title: "取件", priority: "high" });
  expectAdd("记一下顺手取个快递", { title: "取个快递", workload: "small" });
  expectAdd("记一下随手做一下取快递", { title: "做一下取快递", workload: "small" });
  expectAdd("记一下大任务：搬仓库", { title: "搬仓库", workload: "large" });
});

test("add：不把编号误判成日期", () => {
  expectAdd("记一下订3号会议室", { title: "订3号会议室" });
  expectAdd("记一下去12楼拿样品", { title: "去12楼拿样品" });
});

test("complete：提取目标关键词", () => {
  const milk = parseIntent("牛奶买好了", now);
  assert.deepEqual(milk, { kind: "complete", query: "牛奶" });

  const bought = parseIntent("牛奶买了", now);
  assert.deepEqual(bought, { kind: "complete", query: "牛奶" });

  const marked = parseIntent("把买牛奶标记为已完成", now);
  assert.deepEqual(marked, { kind: "complete", query: "买牛奶" });

  const plain = parseIntent("取快递做完了", now);
  assert.deepEqual(plain, { kind: "complete", query: "取快递" });
});

test("complete：目标为空时交给上层按唯一待办处理", () => {
  const generic = parseIntent("完成任务", now);
  assert.deepEqual(generic, { kind: "complete", query: "" });
  const vague = parseIntent("这条搞定了", now);
  assert.deepEqual(vague, { kind: "complete", query: "" });
});

test("delete：提取目标关键词", () => {
  assert.deepEqual(parseIntent("取快递这条删掉吧", now), { kind: "delete", query: "取快递" });
  assert.deepEqual(parseIntent("把买牛奶删除", now), { kind: "delete", query: "买牛奶" });
  assert.deepEqual(parseIntent("瑜伽课不用了", now), { kind: "delete", query: "瑜伽课" });
});

test("list：区分查看范围", () => {
  assert.deepEqual(parseIntent("我有哪些任务？", now), { kind: "list", filter: "all" });
  assert.deepEqual(parseIntent("看看我的清单", now), { kind: "list", filter: "all" });
  assert.deepEqual(parseIntent("看看没完成的", now), { kind: "list", filter: "open" });
  assert.deepEqual(parseIntent("有哪些已经完成了的", now), { kind: "list", filter: "done" });
  assert.deepEqual(parseIntent("今天有哪些任务到期？", now), { kind: "list", filter: "today" });
});

test("chat：无法识别时不当成任务操作", () => {
  assert.deepEqual(parseIntent("你好呀", now), { kind: "chat" });
  assert.deepEqual(parseIntent("今天天气怎么样", now), { kind: "chat" });
  assert.deepEqual(parseIntent("", now), { kind: "chat" });
});

test("parseMultiAdd：一条消息多个添加", () => {
  const multi = parseMultiAdd("帮我记一下买牛奶，再记一条取快递", now);
  assert.ok(multi);
  assert.deepEqual(
    multi?.map((intent) => (intent.kind === "add" ? intent.title : "")),
    ["买牛奶", "取快递"],
  );
  assert.equal(parseMultiAdd("帮我记一下买牛奶", now), null);
  assert.equal(parseMultiAdd("牛奶买好了，取快递删掉", now), null);
});

test("fuzzyMatch：中文模糊匹配", () => {
  const candidates = [
    { id: "1", title: "买牛奶", index: 0 },
    { id: "2", title: "洗衣服", index: 1 },
    { id: "3", title: "取快递", index: 2 },
  ];
  assert.equal(fuzzyMatch("牛奶", candidates)?.id, "1");
  assert.equal(fuzzyMatch("衣服", candidates)?.id, "2");
  assert.equal(fuzzyMatch("取快递", candidates)?.id, "3");
  assert.equal(fuzzyMatch("奶茶", candidates), null);
  assert.equal(fuzzyMatch("", candidates), null);
  assert.equal(fuzzyMatch("牛奶", []), null);
});

test("parseDue：常见时间表达", () => {
  assert.equal(parseDue("今天", now)?.dueAt, "2026-11-30T23:59:00");
  assert.equal(parseDue("明天", now)?.dueAt, "2026-12-01T23:59:00");
  assert.equal(parseDue("后天", now)?.dueAt, "2026-12-02T23:59:00");
  assert.equal(parseDue("大后天", now)?.dueAt, "2026-12-03T23:59:00");
  assert.equal(parseDue("周五", now)?.dueAt, "2026-12-04T23:59:00");
  assert.equal(parseDue("下周五", now)?.dueAt, "2026-12-11T23:59:00");
  assert.equal(parseDue("周日", now)?.dueAt, "2026-12-06T23:59:00");
  assert.equal(parseDue("12月5日", now)?.dueAt, "2026-12-05T23:59:00");
  assert.equal(parseDue("3月5日", now)?.dueAt, "2027-03-05T23:59:00");
  assert.equal(parseDue("3号", now)?.dueAt, "2026-12-03T23:59:00");
  assert.equal(parseDue("月底", now)?.dueAt, "2026-11-30T23:59:00");
  assert.equal(parseDue("下午3点半", now)?.dueAt, "2026-11-30T15:30:00");
  assert.equal(parseDue("晚上8点", now)?.dueAt, "2026-11-30T20:00:00");
  assert.equal(parseDue("上午12点", now)?.dueAt, "2026-11-30T00:00:00");
  assert.equal(parseDue("9:30", now)?.dueAt, "2026-11-30T09:30:00");
  assert.equal(parseDue("3号会议室", now), null);
  assert.equal(parseDue("买牛奶", now), null);
});
