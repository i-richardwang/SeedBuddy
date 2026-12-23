import { expect, test } from "bun:test";

import { csv } from "./csv";

test("fields are quoted only where the format needs it, and records end in CRLF", () => {
  expect(
    csv([
      ["name", "note"],
      ['MS "half", 2%', "first\nsecond"],
      ["1 mg/L; dark", "a\rb"],
    ]),
  ).toBe(
    '\uFEFFname,note\r\n"MS ""half"", 2%","first\nsecond"\r\n1 mg/L; dark,"a\rb"\r\n',
  );
});

test("numbers and booleans are written for a statistics package, and a missing value stays empty", () => {
  expect(csv([[0, 0.125, true, false, null, "", "萌发"]])).toBe(
    "\uFEFF0,0.125,TRUE,FALSE,,,萌发\r\n",
  );
});
