import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { InjectionWarning } from "./InjectionWarning";

afterEach(cleanup);

describe("InjectionWarning", () => {
	it("shows the source and a label for every detected kind", () => {
		render(
			<InjectionWarning
				kinds={["instruction-override", "delimiter-escape"]}
				source="https://example.test/page"
			/>,
		);

		const warning = screen.getByRole("alert");
		expect(warning.textContent).toContain("https://example.test/page");
		expect(screen.getAllByRole("listitem")).toHaveLength(2);
		expect(warning.textContent).toContain("指示の上書き");
		expect(warning.textContent).toContain("区切りの脱出");
	});

	it("labels the remaining kinds", () => {
		render(<InjectionWarning kinds={["role-impersonation", "tool-call-induction"]} source="s" />);

		expect(screen.getByText("役割のなりすまし")).toBeTruthy();
		expect(screen.getByText("ツール呼び出しの誘導")).toBeTruthy();
	});

	it("shows an unknown kind from the stream as plain text", () => {
		render(<InjectionWarning kinds={["constructor", "<b>x</b>"] as never} source="s" />);

		expect(screen.getByText("constructor")).toBeTruthy();
		expect(screen.getByText("<b>x</b>")).toBeTruthy();
	});

	it("renders the source as text, never as markup", () => {
		const { container } = render(
			<InjectionWarning kinds={["instruction-override"]} source={'<img src=x onerror="1">'} />,
		);

		expect(container.querySelector("img")).toBeNull();
		expect(screen.getByRole("alert").textContent).toContain('<img src=x onerror="1">');
	});

	it("renders nothing when no kind was detected", () => {
		const { container } = render(<InjectionWarning kinds={[]} source="s" />);

		expect(container.innerHTML).toBe("");
	});
});
