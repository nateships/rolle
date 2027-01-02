import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Input } from "@/components/ui/input";

it("turns off text correction", () => {
  render(<Input aria-label="Search sessions" />);
  const input = screen.getByRole("textbox", { name: "Search sessions" });
  expect(input).toHaveAttribute("autocorrect", "off");
  expect(input).toHaveAttribute("spellcheck", "false");
});
