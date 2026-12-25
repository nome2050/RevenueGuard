import assert from "node:assert/strict";
import { test } from "node:test";
import { csvCell, landing, plainTitle, progress, recovered, stepOf } from "../src/story.ts";

const f = (check: string, supplier: string, invoice_no: string, verdict = "confirmed", unpaid = false) =>
  ({ check, supplier, invoice_no, verdict, unpaid }) as Parameters<typeof plainTitle>[0];

test("no invoices lands on files", () => assert.equal(landing({ invoices: 0, checked: false }), "files"));
test("unchecked lands on check", () => assert.equal(landing({ invoices: 5, checked: false }), "check"));
test("waiting lands on that case", () =>
  assert.equal(landing({ invoices: 5, checked: true, firstWaiting: "duplicate:GL-1004:0" }), "decide/duplicate%3AGL-1004%3A0"));
test("nothing waiting lands on claim", () => assert.equal(landing({ invoices: 5, checked: true }), "claim"));

test("old routes map to steps", () => {
  assert.equal(stepOf("files"), "files");
  assert.equal(stepOf("investigate"), "check");
  assert.equal(stepOf("findings"), "decide");
  assert.equal(stepOf("decide"), "decide");
  assert.equal(stepOf("letters"), "claim");
  assert.equal(stepOf("aiops"), null);
});

test("titles per kind", () => {
  assert.equal(plainTitle(f("duplicate", "Gulf Logistics Co.", "GL-1004")), "Gulf Logistics Co. was paid twice for GL-1004");
  assert.equal(plainTitle(f("price", "Najd Industrial Supplies", "NJ-1012")), "Najd Industrial Supplies charged more than the contract price on NJ-1012");
  assert.equal(plainTitle(f("fee", "Falcon IT Services", "FA-1008")), "Falcon IT Services added a charge the contract does not allow on FA-1008");
  assert.equal(plainTitle(f("discount", "Red Sea Packaging", "RS-1010")), "Red Sea Packaging did not give the discount the contract promises on RS-1010");
  assert.equal(plainTitle(f("math", "Najd Industrial Supplies", "NJ-1012")), "NJ-1012 from Najd Industrial Supplies does not add up");
  assert.equal(plainTitle(f("tax", "Red Sea Packaging", "RS-1010")), "Red Sea Packaging charged too much tax on RS-1010");
});

test("not sure says may have", () => {
  assert.equal(plainTitle(f("price", "Horizon Facilities Services", "HZ-1008", "needs_review")),
    "Horizon Facilities Services may have charged more than the contract price on HZ-1008");
  assert.equal(plainTitle(f("duplicate", "Gulf Logistics Co.", "GL-1004", "needs_review")), "Gulf Logistics Co. may have been paid twice for GL-1004");
  assert.equal(plainTitle(f("math", "Acme", "A-1", "needs_review")), "A-1 from Acme may not add up");
});

test("unpaid says billed", () =>
  assert.equal(plainTitle(f("duplicate", "Gulf Logistics Co.", "GL-1004", "confirmed", true)), "Gulf Logistics Co. was billed twice for GL-1004"));

test("correct says correct", () =>
  assert.equal(plainTitle(f("fee", "Falcon IT Services", "FA-1008", "dismissed")), "FA-1008 from Falcon IT Services looked wrong but is correct"));

test("a csv cell never starts a formula", () => {
  assert.equal(csvCell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
  assert.equal(csvCell("-5"), "\"'-5\"");
  assert.equal(csvCell("Bolt"), "\"Bolt\"");
});

test("rule titles", () => {
  assert.equal(plainTitle(f("rule", "ALL IP d.o.o.", "AL-1")), "ALL IP d.o.o. did not follow the contract on AL-1");
  assert.equal(plainTitle(f("rule", "ALL IP d.o.o.", "AL-1", "needs_review")), "ALL IP d.o.o. may not have followed the contract on AL-1");
});

test("a rule title names the rule", () => {
  const r = { ...f("rule", "ALL IP d.o.o.", "AL-1"), signal: "per-minute rate: Serbia mobile calls" } as Parameters<typeof plainTitle>[0];
  assert.equal(plainTitle(r), "ALL IP d.o.o. did not follow the contract on AL-1: per-minute rate");
});

test("a claim paid back with no amount recorded counts in full", () => {
  const c = (status: string, amount: number, received: number | null) => ({ status, amount, received }) as Parameters<typeof recovered>[0][0];
  // Marked paid in bulk, or by a reply with no amount printed: the server keeps received empty
  assert.equal(recovered([c("paid", 100, null), c("paid", 50, null)]), 150);
  assert.equal(recovered([c("paid", 100, 40), c("agreed", 80, 30), c("sent", 70, null), c("disputed", 10, null)]), 70);
});

test("progress follows finished steps and never goes back", () => {
  const run: Parameters<typeof progress>[0] = [
    { kind: "step", text: "Plan: check" }, { kind: "step", text: "Read a.pdf", of: 2 }, { kind: "step", text: "Read b.pdf", of: 2 },
    { kind: "step", text: "Scanned" }, { kind: "case", of: 2 }, { kind: "closed" }, { kind: "case", of: 2 }, { kind: "closed" },
    { kind: "objection", text: "weak" }, { kind: "case", of: 1 }, { kind: "closed" }, { kind: "step", text: "Verified" }, { kind: "done" },
  ];
  const seen = run.map((_, i) => progress(run.slice(0, i + 1)));
  assert.deepEqual(seen, [5, 18, 30, 35, 35, 60, 60, 85, 88, 88, 88, 90, 100]);
  assert.equal(progress([]), 1);
});
