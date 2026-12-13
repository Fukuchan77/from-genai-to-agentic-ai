import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/ai/extract-task";
import { createTaskStore, type StoredTask } from "@/lib/ai/task-store";

/**
 * Behavior of the in-memory task store (ADR 5-12). The store only
 * keeps tasks, gives them sequential IDs (`task-1`, `task-2`, ...) and never reuses a removed ID. The
 * ban on touching files, the network, environment variables and the clock is a static check in
 * `agent-contract.test.ts`, not here.
 */

const WRITE_REPORT: Task = { title: "Write the report", priority: "high", dueDate: "2026-12-05" };
const BUY_MILK: Task = { title: "Buy milk", priority: "low", dueDate: null };
const CALL_DENTIST: Task = { title: "Call the dentist", priority: "medium", dueDate: "2026-12-01" };

describe("createTaskStore: listing", { timeout: 1000 }, () => {
  it("starts empty when no initial tasks are given", () => {
    expect(createTaskStore().list()).toEqual([]);
  });

  it("gives the initial tasks sequential IDs in the order they were passed (2.7)", () => {
    const store = createTaskStore([WRITE_REPORT, BUY_MILK]);

    expect(store.list()).toEqual([
      { id: "task-1", ...WRITE_REPORT },
      { id: "task-2", ...BUY_MILK },
    ]);
  });

  it("returns a copy: changing the returned array does not change the store (2.1)", () => {
    const store = createTaskStore([WRITE_REPORT]);

    // The type says readonly. This test changes the array at run time on purpose, to prove the store does not
    // share it, so the one assertion below is justified by that purpose.
    const listed = store.list() as StoredTask[];
    listed.push({ id: "task-99", title: "Injected", priority: "low", dueDate: null });
    listed.length = 0;

    expect(store.list()).toEqual([{ id: "task-1", ...WRITE_REPORT }]);
  });

  it("returns copies of the tasks too: changing a task in the copy does not change the store (2.1)", () => {
    const store = createTaskStore([WRITE_REPORT]);

    const [copied] = store.list();
    if (copied === undefined) {
      throw new Error("the store should hold one task");
    }
    copied.title = "Changed by the caller";

    expect(store.list()).toEqual([{ id: "task-1", ...WRITE_REPORT }]);
  });

  it("returns a new array on each call", () => {
    const store = createTaskStore([WRITE_REPORT]);

    expect(store.list()).not.toBe(store.list());
  });

  it("does not follow later changes to the array that was passed in", () => {
    const initial: Task[] = [WRITE_REPORT];
    const store = createTaskStore(initial);

    initial.push(BUY_MILK);

    expect(store.list()).toEqual([{ id: "task-1", ...WRITE_REPORT }]);
  });
});

describe("createTaskStore: add", { timeout: 1000 }, () => {
  it("gives the first task of an empty store the ID task-1", () => {
    const store = createTaskStore();

    expect(store.add(WRITE_REPORT)).toEqual({ id: "task-1", ...WRITE_REPORT });
    expect(store.list()).toEqual([{ id: "task-1", ...WRITE_REPORT }]);
  });

  it("gives the next number after the initial tasks and returns the stored task (2.2)", () => {
    const store = createTaskStore([WRITE_REPORT, BUY_MILK]);

    const added = store.add(CALL_DENTIST);

    expect(added).toEqual({ id: "task-3", ...CALL_DENTIST });
    expect(store.list()).toEqual([
      { id: "task-1", ...WRITE_REPORT },
      { id: "task-2", ...BUY_MILK },
      { id: "task-3", ...CALL_DENTIST },
    ]);
  });

  it("returns a copy: changing the returned task does not change the store, as with list (2.1, 2.2)", () => {
    const store = createTaskStore();

    const added = store.add(WRITE_REPORT);
    added.title = "Changed by the caller";
    added.priority = "low";

    expect(store.list()).toEqual([{ id: "task-1", ...WRITE_REPORT }]);
  });

  it("keeps the title, the priority and the due date as given, including a null due date (2.2)", () => {
    const store = createTaskStore();

    expect(store.add(BUY_MILK)).toEqual({
      id: "task-1",
      title: "Buy milk",
      priority: "low",
      dueDate: null,
    });
  });

  it("adds exactly one task per call (2.2)", () => {
    const store = createTaskStore([WRITE_REPORT]);

    store.add(BUY_MILK);

    expect(store.list()).toHaveLength(2);
  });

  // A variable is not an object literal, so the compiler does not reject the extra keys: only the store's own
  // copying keeps them out. The agent path is guarded by a strict schema; this is the store's own guard.
  it("takes the ID from its own counter and keeps only the four fields, whatever else the given object holds (2.2, 2.7)", () => {
    const smuggled = { ...BUY_MILK, id: "evil", extra: 1 };
    // The ID that the store will give next: a store that trusts the given ID would hand out a duplicate.
    const duplicating = { ...BUY_MILK, id: "task-1", extra: 2 };
    const store = createTaskStore();

    const added = store.add(smuggled);
    const next = store.add(duplicating);

    expect(added.id, "the caller cannot choose the ID").toBe("task-1");
    expect(next.id, "the counter goes on, whatever ID the caller gave").toBe("task-2");
    for (const task of [added, next, ...store.list()]) {
      expect(Object.keys(task).sort(), JSON.stringify(task)).toEqual([
        "dueDate",
        "id",
        "priority",
        "title",
      ]);
    }
    expect(store.list()).toEqual([
      { id: "task-1", ...BUY_MILK },
      { id: "task-2", ...BUY_MILK },
    ]);
  });

  it("gives the initial tasks the same treatment: its own IDs and the four fields only (2.2, 2.7)", () => {
    const smuggled = { ...WRITE_REPORT, id: "evil", extra: 1 };

    const store = createTaskStore([smuggled]);

    expect(store.list()).toEqual([{ id: "task-1", ...WRITE_REPORT }]);
    for (const task of store.list()) {
      expect(Object.keys(task).sort(), JSON.stringify(task)).toEqual([
        "dueDate",
        "id",
        "priority",
        "title",
      ]);
    }
  });
});

describe("createTaskStore: remove", { timeout: 1000 }, () => {
  it("removes exactly the task with the ID and returns it (2.3)", () => {
    const store = createTaskStore([WRITE_REPORT, BUY_MILK, CALL_DENTIST]);

    const removed = store.remove("task-2");

    expect(removed).toEqual({ id: "task-2", ...BUY_MILK });
    expect(store.list()).toEqual([
      { id: "task-1", ...WRITE_REPORT },
      { id: "task-3", ...CALL_DENTIST },
    ]);
  });

  it("returns undefined for an unknown ID and leaves the store unchanged (2.4)", () => {
    const store = createTaskStore([WRITE_REPORT, BUY_MILK]);
    const before = store.list();

    expect(store.remove("task-99")).toBeUndefined();
    expect(store.list()).toEqual(before);
  });

  it("returns undefined for an empty ID and for an ID that only looks like one (2.4)", () => {
    const store = createTaskStore([WRITE_REPORT]);

    expect(store.remove("")).toBeUndefined();
    expect(store.remove("1")).toBeUndefined();
    expect(store.remove("Task-1")).toBeUndefined();
    expect(store.remove("task-1 ")).toBeUndefined();
    expect(store.list()).toEqual([{ id: "task-1", ...WRITE_REPORT }]);
  });

  it("removes a task only once: a second remove of the same ID finds nothing (2.3, 2.4)", () => {
    const store = createTaskStore([WRITE_REPORT, BUY_MILK]);

    expect(store.remove("task-1")).toEqual({ id: "task-1", ...WRITE_REPORT });
    expect(store.remove("task-1")).toBeUndefined();
    expect(store.list()).toEqual([{ id: "task-2", ...BUY_MILK }]);
  });
});

describe("createTaskStore: sequential IDs", { timeout: 1000 }, () => {
  it("does not reuse the ID of the last task that was removed (2.7)", () => {
    const store = createTaskStore([WRITE_REPORT, BUY_MILK]);

    store.remove("task-2");
    const added = store.add(CALL_DENTIST);

    expect(added.id).toBe("task-3");
    expect(store.list().map((task) => task.id)).toEqual(["task-1", "task-3"]);
  });

  it("does not reuse the ID of a task that was removed from the middle (2.7)", () => {
    const store = createTaskStore([WRITE_REPORT, BUY_MILK, CALL_DENTIST]);

    store.remove("task-2");
    const added = store.add(WRITE_REPORT);

    expect(added.id).toBe("task-4");
    expect(store.list().map((task) => task.id)).toEqual(["task-1", "task-3", "task-4"]);
  });

  it("does not reuse an ID after the store has been emptied (2.7)", () => {
    const store = createTaskStore();

    store.add(WRITE_REPORT);
    store.remove("task-1");

    expect(store.add(BUY_MILK).id).toBe("task-2");
  });

  it("does not use up a number for a remove that found nothing (2.4, 2.7)", () => {
    const store = createTaskStore([WRITE_REPORT]);

    store.remove("task-99");

    expect(store.add(BUY_MILK).id).toBe("task-2");
  });

  it("gives the same IDs to the same tasks when the same operations run in the same order (2.7)", () => {
    function run(): readonly { id: string; title: string }[] {
      const store = createTaskStore([WRITE_REPORT]);
      store.add(BUY_MILK);
      store.remove("task-1");
      store.add(CALL_DENTIST);
      store.remove("task-99");
      store.add(WRITE_REPORT);
      return store.list().map(({ id, title }) => ({ id, title }));
    }

    const expected = [
      { id: "task-2", title: "Buy milk" },
      { id: "task-3", title: "Call the dentist" },
      { id: "task-4", title: "Write the report" },
    ];
    expect(run()).toEqual(expected);
    expect(run()).toEqual(expected);
  });

  it("keeps separate counters for separate stores", () => {
    const first = createTaskStore();
    const second = createTaskStore();

    first.add(WRITE_REPORT);
    first.add(BUY_MILK);

    expect(second.add(CALL_DENTIST).id).toBe("task-1");
  });
});
