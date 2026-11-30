import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createAgent, type Classifier } from "./agent.ts";
import { createJsonTaskStore } from "./task-store.ts";

// 固定「现在」：2026-11-30（周一）10:00。
const NOW = new Date(2026, 10, 30, 10, 0, 0);

function startAgent(t: TestContext, classify?: Classifier) {
  return (async () => {
    const directory = await mkdtemp(join(tmpdir(), "xiaoming-agent-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const tasks = createJsonTaskStore(join(directory, "tasks.json"));
    const agent = createAgent(tasks, { now: () => NOW, classify });
    return { agent, tasks };
  })();
}

async function say(
  agent: { reply: (messages: { role: "user"; content: string }[]) => Promise<string> },
  text: string,
) {
  return agent.reply([{ role: "user", content: text }]);
}

test("验收对话：创建、查看、完成、删除全流程", async (t) => {
  const { agent, tasks } = await startAgent(t);

  await say(agent, "帮我记一下买牛奶");
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["买牛奶"],
  );

  await say(agent, "再记一条取快递");
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["买牛奶", "取快递"],
  );

  const listed = await say(agent, "我有哪些任务？");
  assert.match(listed, /买牛奶/);
  assert.match(listed, /取快递/);
  assert.match(listed, /⬜/);

  await say(agent, "牛奶买好了");
  const afterComplete = tasks.list();
  assert.equal(afterComplete.find((task) => task.title === "买牛奶")?.done, true);
  assert.equal(afterComplete.find((task) => task.title === "取快递")?.done, false);

  await say(agent, "取快递这条删掉吧");
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["买牛奶"],
  );

  const final = await say(agent, "再给我看看清单");
  assert.match(final, /买牛奶/);
  assert.doesNotMatch(final, /取快递/);
});

test("完成：目标匹配不到时友好提示且不改数据", async (t) => {
  const { agent, tasks } = await startAgent(t);
  await say(agent, "帮我记一下买牛奶");

  const reply = await say(agent, "瑜伽课做完了");
  assert.match(reply, /没找到/);
  assert.match(reply, /买牛奶/);
  assert.equal(tasks.list()[0].done, false);
});

test("完成：没提目标且只有一项待办时完成它", async (t) => {
  const { agent, tasks } = await startAgent(t);
  await say(agent, "帮我记一下买牛奶");
  const reply = await say(agent, "这条搞定了");
  assert.match(reply, /买牛奶/);
  assert.equal(tasks.list()[0].done, true);
});

test("查看：空清单给出引导", async (t) => {
  const { agent } = await startAgent(t);
  const reply = await say(agent, "看看我的清单");
  assert.match(reply, /空/);
});

test("添加：一条消息可以记多条", async (t) => {
  const { agent, tasks } = await startAgent(t);
  await say(agent, "帮我记一下买牛奶，再记一条取快递");
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["买牛奶", "取快递"],
  );
});

test("到期：今天到期的筛选只含当天任务", async (t) => {
  const { agent, tasks } = await startAgent(t);
  await say(agent, "记一下今天交报告");
  await say(agent, "帮我记一下明天买牛奶");

  const reply = await say(agent, "今天有哪些任务到期？");
  assert.match(reply, /交报告/);
  assert.doesNotMatch(reply, /买牛奶/);
  assert.equal(tasks.list().length, 2);
});

test("扩展字段：dueAt/priority/workload 落库", async (t) => {
  const { agent, tasks } = await startAgent(t);
  await say(agent, "记一下明天下午3点买牛奶，很紧急");
  const task = tasks.list()[0];
  assert.equal(task.title, "买牛奶");
  assert.equal(task.dueAt, "2026-12-01T15:00:00");
  assert.equal(task.priority, "high");
});

test("模型兜底：规则未命中时走注入的分类器", async (t) => {
  const classifier: Classifier = async () => ({
    intent: "add",
    title: "交周报",
    dueAt: "2026-12-01T18:00:00",
  });
  const { agent, tasks } = await startAgent(t, classifier);

  // 用一条不触发任何规则的消息，确保走到模型兜底分支。
  const reply = await say(agent, "回头抽空写周报");
  assert.match(reply, /交周报/);
  assert.equal(tasks.list()[0].title, "交周报");
  assert.equal(tasks.list()[0].dueAt, "2026-12-01T18:00:00");
});

test("模型兜底：分类器抛错时降级闲聊且不抛出", async (t) => {
  const classifier: Classifier = async () => {
    throw new Error("模型不可用");
  };
  const { agent } = await startAgent(t, classifier);

  const reply = await say(agent, "随便说点啥");
  assert.match(reply, /小明/);
});

test("模型兜底：未配置密钥时基础功能不受影响", async (t) => {
  const { agent, tasks } = await startAgent(t);
  await say(agent, "帮我记一下买牛奶");
  const reply = await say(agent, "今天天气如何");
  assert.equal(typeof reply, "string");
  assert.match(reply, /小明/);
  assert.equal(tasks.list().length, 1);
});

test("健壮性：异常输入不抛出，历史不以用户消息结尾时返回欢迎语", async (t) => {
  const { agent } = await startAgent(t);
  const noisy = await say(agent, "🎉".repeat(500));
  assert.equal(typeof noisy, "string");
  const welcome = await agent.reply([{ role: "assistant", content: "你好" }]);
  assert.equal(welcome, "你好，欢迎使用小明智能体");
});
