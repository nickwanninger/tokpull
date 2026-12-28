import { expect, test } from "bun:test";
import { money, tickMoney } from "./format";

// Ported from the old dashboard tests: small costs stay visible.
test("money keeps small costs visible", () => {
  expect(money(0)).toBe("$0.00");
  expect(money(1.234)).toBe("$1.23");
  expect(money(0.0099)).toBe("$0.0099");
  expect(money(0.000001)).toBe("$0.000001");
  expect(money(0.0000001)).toBe("<$0.000001");
  expect(money(-0.0000001)).toBe(">−$0.000001");
  expect(money(-0.00012)).toBe("-$0.00012");
  expect(tickMoney(0.00012)).toBe(money(0.00012));
  expect(tickMoney(1000)).toBe("$1K");
});
