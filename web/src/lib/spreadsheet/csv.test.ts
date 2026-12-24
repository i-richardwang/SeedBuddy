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

test("text that a spreadsheet program would run as a formula is kept as text", () => {
  expect(
    csv([
      ["=1+1", "+SUM(A1)", "@cmd", "-2+3", "\tTAB", "\rCR"],
      ['=HYPERLINK("http://x","y")', "a=b", "1-2", "'=1"],
    ]),
  ).toBe(
    "\uFEFF'=1+1,'+SUM(A1),'@cmd,'-2+3,'\tTAB,\"'\rCR\"\r\n" +
      `"'=HYPERLINK(""http://x"",""y"")",a=b,1-2,'=1\r\n`,
  );
});

test("negative and signed numbers stay as they are, written as numbers or as text", () => {
  expect(
    csv([
      [-3, -0.125, -1e-7],
      ["-3", "-0.5", "+2", "-1.5e-7", "-.5"],
      ["-", "-5 °C", "+/-"],
    ]),
  ).toBe(
    "\uFEFF-3,-0.125,-1e-7\r\n-3,-0.5,+2,-1.5e-7,-.5\r\n'-,'-5 °C,'+/-\r\n",
  );
});
