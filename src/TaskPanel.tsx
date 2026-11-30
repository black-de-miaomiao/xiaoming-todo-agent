import { useCallback, useEffect, useState } from "react";

export interface Task {
  id: string;
  title: string;
  done: boolean;
  dueAt?: string;
  priority?: string;
  workload?: string;
}

function formatDue(iso: string): string {
  const matched = iso.match(/^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/);
  if (!matched) return iso;
  const short = iso.slice(5, 10);
  return matched[1] === "23:59" ? `${short} 截止` : `${short} ${matched[1]}`;
}

interface TaskPanelProps {
  /** 每来一轮助手回复就自增，触发清单刷新 */
  refreshKey: number;
}

export function TaskPanel({ refreshKey }: TaskPanelProps) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/tasks");
      setTasks((await response.json()) as Task[]);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function toggle(task: Task) {
    await fetch(`/api/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ done: !task.done }),
    });
    await load();
  }

  async function remove(task: Task) {
    await fetch(`/api/tasks/${task.id}`, { method: "DELETE" });
    await load();
  }

  const open = tasks.filter((task) => !task.done).length;

  return (
    <aside className="tasks" aria-label="任务清单">
      <header className="tasks-header">
        <strong>任务清单</strong>
        <span>{open} 项待办</span>
      </header>
      {failed && <p className="tasks-error">清单加载失败，稍后会自动重试。</p>}
      {!failed && tasks.length === 0 && (
        <p className="tasks-empty">还没有任务，跟小明说「帮我记一下」就能添加。</p>
      )}
      <ul className="task-list">
        {tasks.map((task) => (
          <li key={task.id} className={task.done ? "task done" : "task"}>
            <button
              type="button"
              className="toggle"
              aria-pressed={task.done}
              aria-label={
                task.done ? `将「${task.title}」标记为未完成` : `将「${task.title}」标记为已完成`
              }
              onClick={() => void toggle(task)}
            >
              {task.done ? "✅" : "⬜"}
            </button>
            <div className="task-body">
              <span className="task-title">{task.title}</span>
              {(task.dueAt || task.priority === "high" || task.workload) && (
                <span className="task-tags">
                  {task.dueAt && <span className="tag due">📅 {formatDue(task.dueAt)}</span>}
                  {task.priority === "high" && <span className="tag priority">高优</span>}
                  {task.workload === "small" && <span className="tag">顺手</span>}
                  {task.workload === "large" && <span className="tag">费时</span>}
                </span>
              )}
            </div>
            <button
              type="button"
              className="remove"
              aria-label={`删除「${task.title}」`}
              onClick={() => void remove(task)}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
