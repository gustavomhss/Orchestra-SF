import { expect, test } from "bun:test"
import { Buffer } from "node:buffer"
import { runSfPlannerScenarioWorkControl } from "./fixture/sucafina-planner-scenario-work.test.ts"

/** A native composition control in one isolated child, not installed UI qualification. */
test("Planner scenario work keeps exact native ownership and the complete canonical sibling reader", async () => {
  const receipt = await runSfPlannerScenarioWorkControl(import.meta.path)
  expect(receipt.schema).toBe("sf-planner-scenario-work-v1")
  expect(receipt.qualification).toBe(false)
  expect(receipt.omniSpawns).toBe(1)
  expect(receipt.omniDelegations).toBe(0)
  expect({ nativeFinanceWorks: receipt.nativeFinanceWorks, positiveCanonicalBatches: receipt.positiveCanonicalBatches,
    absentCanonicalBatches: receipt.absentCanonicalBatches, replacedFrameBatches: receipt.replacedFrameBatches,
    poisonedFrameBatches: receipt.poisonedFrameBatches, mutatedPairBatches: receipt.mutatedPairBatches,
    refusedNestedWorks: receipt.refusedNestedWorks }).toEqual({
    nativeFinanceWorks: 1, positiveCanonicalBatches: 2, absentCanonicalBatches: 1,
    replacedFrameBatches: 1, poisonedFrameBatches: 1, mutatedPairBatches: 1, refusedNestedWorks: 0,
  })
  expect(receipt.outcomes).toEqual([
    "absent-keeps-original-logical-route", "real-finance-owner", "original-factory-reader", "full-reader-once-per-call",
    "unregistered-scope-absent", "foreign-host-reader-call-refused", "ordered-pair-only", "work-lease-closes",
    "exact-frame-not-compatible-replacement", "late-read-denied-without-replay",
    "reentrant-frame-denied-without-work-or-replay", "caller-pair-change-denied-after-await", "native-resources-closed",
  ])
  const line = "SF_PLANNER_SCENARIO_WORK_LEASE " + JSON.stringify(receipt) + "\n"
  expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(8_192)
  process.stdout.write(line)
}, 150_000)
