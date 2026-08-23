import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeCompletion } from "../src/completion.js";

test("removes a markdown fence", () => {
  assert.equal(sanitizeCompletion("```markdown\n1865.\n```", "The year was "), "1865.");
});

test("removes an echoed prompt tail", () => {
  assert.equal(sanitizeCompletion("hello world", "Say hello"), " world");
});

test("normalizes newlines", () => {
  assert.equal(sanitizeCompletion("a\r\nb", ""), "a\nb");
});
