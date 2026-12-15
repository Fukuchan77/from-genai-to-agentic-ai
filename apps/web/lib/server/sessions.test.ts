import { createFakeClock } from "@platform/ai-core/ports";
import { describe, expect, it, vi } from "vitest";
import {
	createSessionRegistry,
	getSessionRegistry,
	resetSessionRegistriesForTesting,
} from "./sessions";

const IDLE = 600_000;

function setup(onDispose?: (id: string, value: { name: string }) => void) {
	const clock = createFakeClock(1_000);
	const registry = createSessionRegistry<{ name: string }>({
		clock,
		idleTimeoutMs: IDLE,
		...(onDispose ? { onDispose } : {}),
	});
	return { clock, registry };
}

describe("createSessionRegistry", () => {
	it("returns the value it created, and nothing for an unknown id", () => {
		const { registry } = setup();

		const created = registry.create("s1", () => ({ name: "one" }));

		expect(created).toEqual({ name: "one" });
		expect(registry.get("s1")).toBe(created);
		expect(registry.get("other")).toBeUndefined();
		expect(registry.size()).toBe(1);
	});

	it("refuses to create a session under an id that is in use", () => {
		const { registry } = setup();
		registry.create("s1", () => ({ name: "one" }));

		expect(() => registry.create("s1", () => ({ name: "two" }))).toThrow(/s1|既に|already/u);
		expect(registry.get("s1")).toEqual({ name: "one" });
	});

	it("does not register a session whose factory throws", () => {
		const { registry } = setup();

		expect(() =>
			registry.create("s1", () => {
				throw new Error("boom");
			}),
		).toThrow("boom");

		expect(registry.get("s1")).toBeUndefined();
		expect(registry.size()).toBe(0);
		expect(registry.create("s1", () => ({ name: "again" }))).toEqual({ name: "again" });
	});

	describe("idle disposal", () => {
		it("keeps a session idle for exactly the timeout, and disposes it one millisecond later", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			registry.create("s1", () => ({ name: "one" }));

			clock.advanceBy(IDLE);
			expect(registry.get("s1")).toEqual({ name: "one" });
			expect(onDispose).not.toHaveBeenCalled();

			clock.advanceBy(1);
			expect(registry.get("s1")).toBeUndefined();
			expect(onDispose).toHaveBeenCalledTimes(1);
			expect(onDispose).toHaveBeenCalledWith("s1", { name: "one" });
			expect(registry.size()).toBe(0);
		});

		it("counts idleness from the last touch, and a plain get does not count as activity", () => {
			const { registry, clock } = setup();
			registry.create("s1", () => ({ name: "one" }));
			clock.advanceBy(IDLE - 10);
			registry.touch("s1");
			clock.advanceBy(IDLE);
			expect(registry.get("s1")).toBeDefined();

			clock.advanceBy(1);
			expect(registry.get("s1")).toBeUndefined();

			registry.create("s2", () => ({ name: "two" }));
			clock.advanceBy(IDLE - 10);
			registry.get("s2");
			clock.advanceBy(11);
			expect(registry.get("s2")).toBeUndefined();
		});

		it("ignores a touch for an unknown or already disposed session", () => {
			const { registry, clock } = setup();
			registry.create("s1", () => ({ name: "one" }));
			clock.advanceBy(IDLE + 1);
			registry.get("s1");

			expect(() => registry.touch("s1")).not.toThrow();
			expect(() => registry.touch("never-seen")).not.toThrow();
			expect(registry.get("s1")).toBeUndefined();
		});

		it("lets the same id be created again once the old session expired, disposing the old one once", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			registry.create("s1", () => ({ name: "old" }));
			clock.advanceBy(IDLE + 1);

			const fresh = registry.create("s1", () => ({ name: "new" }));

			expect(fresh).toEqual({ name: "new" });
			expect(onDispose).toHaveBeenCalledTimes(1);
			expect(onDispose).toHaveBeenCalledWith("s1", { name: "old" });
		});

		it("sweeps every expired session at once and reports their ids", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			registry.create("old-a", () => ({ name: "a" }));
			registry.create("old-b", () => ({ name: "b" }));
			clock.advanceBy(IDLE);
			registry.create("fresh", () => ({ name: "f" }));
			clock.advanceBy(1);

			expect(registry.sweep()).toEqual(["old-a", "old-b"]);
			expect(registry.get("fresh")).toBeDefined();
			expect(onDispose).toHaveBeenCalledTimes(2);
			expect(registry.sweep()).toEqual([]);
		});
	});

	describe("dispose", () => {
		it("removes the session, runs the hook once, and reports whether there was one", () => {
			const onDispose = vi.fn();
			const { registry } = setup(onDispose);
			registry.create("s1", () => ({ name: "one" }));

			expect(registry.dispose("s1")).toBe(true);
			expect(registry.dispose("s1")).toBe(false);
			expect(registry.dispose("never-seen")).toBe(false);

			expect(registry.get("s1")).toBeUndefined();
			expect(onDispose).toHaveBeenCalledTimes(1);
		});

		it("forgets the session even if the hook throws, and keeps sweeping the others", () => {
			const onDispose = vi.fn((id: string) => {
				if (id === "bad") throw new Error("hook failed");
			});
			const { registry, clock } = setup(onDispose);
			registry.create("bad", () => ({ name: "bad" }));
			registry.create("good", () => ({ name: "good" }));
			clock.advanceBy(IDLE + 1);

			expect(registry.sweep()).toEqual(["bad", "good"]);
			expect(registry.size()).toBe(0);
			expect(onDispose).toHaveBeenCalledTimes(2);

			registry.create("bad", () => ({ name: "bad" }));
			expect(() => registry.dispose("bad")).not.toThrow();
			expect(registry.get("bad")).toBeUndefined();
		});
	});

	describe("take and restore", () => {
		it("removes a live session in one step, returns its value and last activity, and does not dispose it", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			const created = registry.create("s1", () => ({ name: "one" }));
			clock.advanceBy(500);

			const taken = registry.take("s1");

			expect(taken?.value).toBe(created);
			expect(taken?.lastActive).toBe(1_000);
			expect(registry.get("s1")).toBeUndefined();
			expect(registry.size()).toBe(0);
			expect(registry.take("s1")).toBeUndefined();
			expect(onDispose).not.toHaveBeenCalled();
		});

		it("reports the last touch, not the creation time, as the last activity", () => {
			const { registry, clock } = setup();
			registry.create("s1", () => ({ name: "one" }));
			clock.advanceBy(700);
			registry.touch("s1");

			expect(registry.take("s1")?.lastActive).toBe(1_700);
		});

		it("returns nothing for an unknown id", () => {
			const onDispose = vi.fn();
			const { registry } = setup(onDispose);

			expect(registry.take("never-seen")).toBeUndefined();
			expect(onDispose).not.toHaveBeenCalled();
		});

		it("takes a session idle for exactly the timeout, and disposes one a millisecond later, once", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			registry.create("edge", () => ({ name: "edge" }));
			clock.advanceBy(IDLE);
			expect(registry.take("edge")?.value).toEqual({ name: "edge" });
			expect(onDispose).not.toHaveBeenCalled();

			registry.create("late", () => ({ name: "late" }));
			clock.advanceBy(IDLE + 1);
			expect(registry.take("late")).toBeUndefined();
			expect(onDispose).toHaveBeenCalledTimes(1);
			expect(onDispose).toHaveBeenCalledWith("late", { name: "late" });
			expect(registry.size()).toBe(0);
			expect(registry.take("late")).toBeUndefined();
			expect(onDispose).toHaveBeenCalledTimes(1);
		});

		it("forgets an expired session even when the dispose hook throws", () => {
			const onDispose = vi.fn(() => {
				throw new Error("hook failed");
			});
			const { registry, clock } = setup(onDispose);
			registry.create("s1", () => ({ name: "one" }));
			clock.advanceBy(IDLE + 1);

			expect(registry.take("s1")).toBeUndefined();
			expect(onDispose).toHaveBeenCalledTimes(1);
			expect(registry.size()).toBe(0);
		});

		it("puts a taken session back with its original last activity, so the deadline does not move", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			registry.create("s1", () => ({ name: "one" }));
			clock.advanceBy(IDLE - 100);
			const taken = registry.take("s1");
			if (!taken) throw new Error("expected a live session");
			clock.advanceBy(50);

			expect(registry.restore("s1", taken)).toBe(true);

			expect(registry.get("s1")).toBe(taken.value);
			expect(registry.size()).toBe(1);
			clock.advanceBy(50);
			expect(registry.get("s1")).toBe(taken.value);
			clock.advanceBy(1);
			expect(registry.get("s1")).toBeUndefined();
			expect(onDispose).toHaveBeenCalledTimes(1);
			expect(onDispose).toHaveBeenCalledWith("s1", taken.value);
		});

		it("puts back a session that is exactly at its deadline, and does not put back one a millisecond later", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			registry.create("edge", () => ({ name: "edge" }));
			registry.create("late", () => ({ name: "late" }));
			const edge = registry.take("edge");
			const late = registry.take("late");
			if (!edge || !late) throw new Error("expected live sessions");

			clock.advanceBy(IDLE);
			expect(registry.restore("edge", edge)).toBe(true);
			expect(onDispose).not.toHaveBeenCalled();

			clock.advanceBy(1);
			expect(registry.restore("late", late)).toBe(false);

			expect(registry.get("late")).toBeUndefined();
			expect(registry.size()).toBe(1);
			expect(onDispose).toHaveBeenCalledTimes(1);
			expect(onDispose).toHaveBeenCalledWith("late", late.value);
		});

		it("still forgets the session when the hook throws while restoring an expired one", () => {
			const onDispose = vi.fn(() => {
				throw new Error("hook failed");
			});
			const { registry, clock } = setup(onDispose);
			registry.create("s1", () => ({ name: "one" }));
			const taken = registry.take("s1");
			if (!taken) throw new Error("expected a live session");
			clock.advanceBy(IDLE + 1);

			expect(registry.restore("s1", taken)).toBe(false);
			expect(registry.size()).toBe(0);
		});

		it("leaves a session that was registered again under the same id untouched", () => {
			const onDispose = vi.fn();
			const { registry } = setup(onDispose);
			registry.create("s1", () => ({ name: "old" }));
			const taken = registry.take("s1");
			if (!taken) throw new Error("expected a live session");
			const fresh = registry.create("s1", () => ({ name: "new" }));

			expect(registry.restore("s1", taken)).toBe(false);

			expect(registry.get("s1")).toBe(fresh);
			expect(registry.size()).toBe(1);
			expect(onDispose).not.toHaveBeenCalled();
		});

		it("replaces an expired session registered again under the same id, disposing that one once", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			registry.create("s1", () => ({ name: "old" }));
			clock.advanceBy(IDLE - 10);
			const taken = registry.take("s1");
			if (!taken) throw new Error("expected a live session");
			registry.create("s1", () => ({ name: "new" }));
			clock.advanceBy(IDLE + 1);
			// The newcomer is past its deadline; the taken session was last active 10 ms later than it.
			const returning = { value: taken.value, lastActive: clock.now() - 5 };

			expect(registry.restore("s1", returning)).toBe(true);

			expect(registry.get("s1")).toBe(taken.value);
			expect(registry.size()).toBe(1);
			expect(onDispose).toHaveBeenCalledTimes(1);
			expect(onDispose).toHaveBeenCalledWith("s1", { name: "new" });
		});

		it("lets a sweep dispose a restored session once it is past its original deadline", () => {
			const onDispose = vi.fn();
			const { registry, clock } = setup(onDispose);
			registry.create("s1", () => ({ name: "one" }));
			const taken = registry.take("s1");
			if (!taken) throw new Error("expected a live session");
			clock.advanceBy(IDLE);
			registry.restore("s1", taken);
			expect(registry.sweep()).toEqual([]);

			clock.advanceBy(1);

			expect(registry.sweep()).toEqual(["s1"]);
			expect(onDispose).toHaveBeenCalledTimes(1);
		});

		it("is shared through the named registries like the other operations", () => {
			resetSessionRegistriesForTesting();
			try {
				const options = { clock: createFakeClock(), idleTimeoutMs: IDLE };
				const registry = getSessionRegistry<{ n: number }>("pending", options);
				registry.create("s1", () => ({ n: 1 }));

				expect(getSessionRegistry<{ n: number }>("pending", options).take("s1")?.value).toEqual({
					n: 1,
				});
				expect(registry.get("s1")).toBeUndefined();
			} finally {
				resetSessionRegistriesForTesting();
			}
		});
	});

	it("rejects an empty id and a non-positive timeout", () => {
		const { registry } = setup();

		expect(() => registry.create("", () => ({ name: "x" }))).toThrow(RangeError);
		for (const idleTimeoutMs of [0, -1, Number.NaN]) {
			expect(() => createSessionRegistry({ clock: createFakeClock(), idleTimeoutMs })).toThrow(
				RangeError,
			);
		}
	});
});

describe("getSessionRegistry: one registry per name in the whole process", () => {
	const options = { clock: createFakeClock(), idleTimeoutMs: IDLE };

	it("returns the same registry for the same name and different ones for different names", () => {
		resetSessionRegistriesForTesting();
		try {
			const a = getSessionRegistry<{ n: number }>("interview", options);
			const again = getSessionRegistry<{ n: number }>("interview", options);
			const other = getSessionRegistry<{ n: number }>("other", options);

			expect(again).toBe(a);
			expect(other).not.toBe(a);
		} finally {
			resetSessionRegistriesForTesting();
		}
	});

	it("shares a session between two copies of the module, as when two routes are separate bundles", async () => {
		resetSessionRegistriesForTesting();
		try {
			const first = getSessionRegistry<{ n: number }>("interview", options);
			first.create("s1", () => ({ n: 1 }));

			vi.resetModules();
			const reloaded = await import("./sessions");
			const second = reloaded.getSessionRegistry<{ n: number }>("interview", options);

			expect(second.get("s1")).toEqual({ n: 1 });
			expect(second.dispose("s1")).toBe(true);
			expect(first.get("s1")).toBeUndefined();
		} finally {
			resetSessionRegistriesForTesting();
		}
	});
});
