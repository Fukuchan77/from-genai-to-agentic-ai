// Stage 5: the in-memory task store. It keeps the tasks of one agent run, gives each one a sequential ID and
// nothing else. The only import is the type of a task: the store never touches files, the network, environment
// variables or the clock. It does not import `server-only` and does not use the AI SDK.
import type { Task } from "./extract-task.ts";

/** A task as the store keeps it: the three fields of `Task` plus the ID that the store gave it. */
export interface StoredTask extends Task {
  readonly id: string;
}

export interface TaskStore {
  /** A copy of the stored tasks, in the order they were added. Changing the returned array or its tasks does not change the store. */
  list(): readonly StoredTask[];
  /** Adds the task with the next ID (`task-1`, `task-2`, ...) and returns a copy of the stored task. Changing the copy does not change the store. */
  add(task: Task): StoredTask;
  /** Removes the task with this ID and returns it. An unknown ID returns `undefined` and changes nothing. */
  remove(id: string): StoredTask | undefined;
}

/**
 * Creates a store that starts with `initial`, in the order given. Each initial task gets an ID as if it had been
 * added. A removed ID is never given out again, so the same operations in the same order always give the same IDs.
 */
export function createTaskStore(initial: readonly Task[] = []): TaskStore {
  const tasks: StoredTask[] = [];
  let lastNumber = 0;

  const store: TaskStore = {
    list: () => tasks.map((task) => ({ ...task })),
    add(task) {
      lastNumber += 1;
      // The fields are copied one by one: the caller cannot set the ID, and no extra key reaches the store.
      const stored: StoredTask = {
        id: `task-${lastNumber}`,
        title: task.title,
        priority: task.priority,
        dueDate: task.dueDate,
      };
      tasks.push(stored);
      return { ...stored };
    },
    remove(id) {
      const index = tasks.findIndex((task) => task.id === id);
      if (index === -1) {
        return undefined;
      }
      const [removed] = tasks.splice(index, 1);
      return removed;
    },
  };

  for (const task of initial) {
    store.add(task);
  }
  return store;
}
