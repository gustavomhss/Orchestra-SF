import { expect, mock, test } from "bun:test"
import { Buffer } from "node:buffer"
import type { DomainPortHost, PortResult } from "../../../../modules/sucafina/Sucafinav1/product/contracts/ports.ts"
import type { PlannerScenarioHost } from "../../../../modules/sucafina/Sucafinav1/product/planner/scenario-comparison-port.ts"

type Receipt = {
  schema: "sf-planner-scenario-work-v1"
  qualification: false
  pid: number
  nativeFinanceWorks: number
  positiveCanonicalBatches: number
  absentCanonicalBatches: number
  replacedFrameBatches: number
  poisonedFrameBatches: number
  mutatedPairBatches: number
  refusedNestedWorks: number
  outcomes: string[]
}

/** Only the child imports the business composition. Factory seams cannot leak
 * into the parent's already-loaded native consumers. */
export async function runSfPlannerScenarioWorkControl(file: string) {
  const [{ AppProcess }, { LayerNode }, { expectSpawn }, { Effect }, { ChildProcess }, { Omni }] = await Promise.all([
    import("@orchestra/core/process"), import("@orchestra/core/effect/layer-node"),
    import("@orchestra/core/test/fixture/omni-expect"), import("effect"), import("effect/unstable/process"),
    import("@orchestra/core/omni"),
  ])
  expectSpawn(file)
  const before = Omni.snapshot()
  const result = await Effect.runPromise(Effect.scoped(Effect.provide(Effect.gen(function* () {
    const processes = yield* AppProcess.Service
    return yield* processes.run(ChildProcess.make(process.execPath, ["test", import.meta.path, "--timeout", "120000"], {
      cwd: import.meta.dir, extendEnv: true, env: { SF_PLANNER_SCENARIO_WORK_CHILD: "1" },
      stdin: "ignore", stdout: "pipe", stderr: "pipe", killSignal: "SIGTERM", forceKillAfter: "1 second",
    }), { timeout: 135_000, maxOutputBytes: 1_048_576, maxErrorBytes: 1_048_576 })
  }), LayerNode.compile(AppProcess.node))))
  const after = Omni.snapshot()
  const stdout = result.stdout.toString("utf8")
  // Preserve child bytes before interpreting exit status or its one receipt.
  console.info("SF_PLANNER_SCENARIO_WORK_OUTPUT " + JSON.stringify({ schema: "sf-child-output-v1",
    exitCode: result.exitCode, stdoutTruncated: result.stdoutTruncated, stderrTruncated: result.stderrTruncated,
    stdoutBytes: result.stdout.length, stderrBytes: result.stderr.length,
    stdoutBase64: result.stdout.toString("base64"), stderrBase64: result.stderr.toString("base64") }))
  if (result.exitCode !== 0 || result.stdoutTruncated || result.stderrTruncated)
    throw new Error("Planner scenario work child failed: " + JSON.stringify({ exitCode: result.exitCode,
      stdoutTruncated: result.stdoutTruncated, stderrTruncated: result.stderrTruncated }))
  const prefix = "SF_PLANNER_SCENARIO_WORK_LEASE "
  const lines = stdout.split("\n").filter((line) => line.startsWith(prefix))
  const line = lines[0]
  if (lines.length !== 1 || !line) throw new Error("The child must publish exactly one completed scenario-work receipt")
  const receipt: unknown = JSON.parse(line.slice(prefix.length))
  if (!receipt || typeof receipt !== "object" || !("schema" in receipt) || receipt.schema !== "sf-planner-scenario-work-v1" ||
    !("qualification" in receipt) || receipt.qualification !== false)
    throw new Error("Invalid Planner scenario-work receipt")
  return { ...(receipt as Receipt), omniSpawns: after.spawns - before.spawns,
    omniDelegations: after.delegations - before.delegations }
}

function gate() {
  let release: (() => void) | undefined
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release: () => {
    if (!release) throw new Error("The test gate was not initialized")
    release()
  } }
}

async function nativeScenarioWork() {
  const proofPath = new URL("../../src/sucafina-product/planner-record-proof-scope.ts", import.meta.url).pathname
  const productPath = new URL("../../../../modules/sucafina/Sucafinav1/product/planner/product.ts", import.meta.url).pathname
  const proofModule = await import("../../src/sucafina-product/planner-record-proof-scope.ts")
  const productModule = await import("../../../../modules/sucafina/Sucafinav1/product/planner/product.ts")
  const makeProof = proofModule.createSfPlannerRecordProofScope
  const makeProduct = productModule.createPlannerProduct
  type ProofScope = ReturnType<typeof makeProof>
  const instances: { host: DomainPortHost; scope: ProofScope; readersCurrent: () => boolean }[] = []
  let measuring = false, batches = 0, scalarReads = 0
  let afterCanonical: (() => void | Promise<void>) | undefined
  // The registry must see the original factory object, not a { observe, run }
  // substitute. This seam observes construction and returns that object unchanged.
  mock.module(proofPath, () => ({ ...proofModule, createSfPlannerRecordProofScope: (input: Parameters<typeof makeProof>[0]) => {
    const scope = makeProof(input)
    instances.push({ host: input.host, scope, readersCurrent: input.readersCurrent })
    return scope
  } }))
  // Counting delegates are born before business captures the reader and methods.
  // In the positive case they return the original Promise and preserve this.
  // Only the negative interleaving cases await a test gate after the full reader.
  mock.module(productPath, () => ({ ...productModule, createPlannerProduct: (input: Parameters<typeof makeProduct>[0]) => {
    const product = makeProduct(input), scenarios = product.scenarios
    if (scenarios) {
      const resolve = scenarios.resolve, batch = scenarios.resolveMany
      scenarios.resolve = function (this: typeof scenarios, ...args: Parameters<typeof resolve>): ReturnType<typeof resolve> {
        if (measuring) scalarReads++
        return Reflect.apply(resolve, this, args)
      }
      if (batch) scenarios.resolveMany = function (this: typeof scenarios, ...args: Parameters<typeof batch>): ReturnType<typeof batch> {
        if (measuring) batches++
        const hook = afterCanonical
        afterCanonical = undefined
        const result: ReturnType<typeof batch> = Reflect.apply(batch, this, args)
        if (!hook) return result
        return (async () => { const values = await result; await hook(); return values })()
      }
    }
    return product
  } }))

  const { sensitivityObservationFixture, sensitivityOk } = await import("../../../../modules/sucafina/Sucafinav1/test/product/wp10/integration/sensitivity-observation-fixture.ts")
  const { compositionTestDeadline } = await import("../../../../modules/sucafina/Sucafinav1/test/product/wp10/integration/composition-test-deadline.ts")
  const { createSfPortfolioComparisonObservation } = await import("../../src/sucafina-product/portfolio-comparison-observation.ts")
  const { readSfPlannerScenarioWork } = await import("../../src/sucafina-product/business-services.ts")
  const { createSfPlannerCalculationRoot, readSfPlannerCalculationRootProof } = await import("../../src/sucafina-product/planner-calculation-root.ts")
  const { currentSfReadonlySnapshotScope, currentSfPlannerReadonlySnapshotScope } = await import("../../../../modules/sucafina/Sucafinav1/product/integration/source-lifecycle.ts")
  const { digestSfValue } = await import("../../../../modules/sucafina/Sucafinav1/product/contracts/canonical.ts")
  const { projectionDigest } = await import("../../../../modules/sucafina/Sucafinav1/product/planner/scenario-comparison-port.ts")
  const deadline = compositionTestDeadline("planner-scenario-work-lease")
  const outcomes: string[] = []
  let nativeFinanceWorks = 0, positiveCanonicalBatches = 0, absentCanonicalBatches = 0
  let replacedFrameBatches = 0, poisonedFrameBatches = 0, mutatedPairBatches = 0, refusedNestedWorks = 0
  try {
    const native = await deadline.phase("native-fixture", () =>
      sensitivityObservationFixture(deadline, "all", "lte", { plannerRecordProof: true }))
    const host = native.authority.host
    const selected = instances.filter((entry) => entry.host === host)
    expect(selected).toHaveLength(1)
    const instance = selected[0]
    if (!instance) throw new Error("The actual business record scope must have been constructed")
    expect(instance.readersCurrent()).toBe(true)
    expect(Object.keys(instance.scope)).toEqual(["observe", "run"])
    const scenarios = native.business.plannerProduct.scenarios
    const observed = native.portfolio.observedScenarios
    if (!scenarios?.resolveMany || !observed?.resolveMany) throw new Error("The actual complete sibling reader is required")
    const readMany = observed.resolveMany
    const pair = { scenarioRefs: [...native.references], criteria: ["cost"] }
    expect(pair.scenarioRefs).toHaveLength(2)
    const request = () => new Request(native.transport.url, { method: "POST", signal: deadline.signal,
      headers: { origin: new URL(native.transport.url).origin } })
    const digest = digestSfValue(pair)
    const call = sensitivityOk(await native.authority.ui.admit(request(), "sf_scenario_compare", digest))
    const otherCall = sensitivityOk(await native.authority.ui.admit(request(), "sf_scenario_compare", digest))
    deadline.own(() => native.authority.ui.finish(call))
    deadline.own(() => native.authority.ui.finish(otherCall))
    expect(await native.authority.ui.validate(call, "sf_scenario_compare", digest)).toBe(true)
    expect(await native.authority.ui.validate(otherCall, "sf_scenario_compare", digest)).toBe(true)
    const root = createSfPlannerCalculationRoot({ host })
    type Proof = NonNullable<ReturnType<typeof root.proof>>
    type Lease = Exclude<ReturnType<typeof readSfPlannerScenarioWork>, false | undefined>
    type Results = Awaited<ReturnType<NonNullable<PlannerScenarioHost["resolveMany"]>>>
    const within = <Value>(work: () => Promise<PortResult<Value>>) => native.business.withCase(call, native.caseRef, {}, () =>
      native.portfolio.withComparisonObservation(call, work))
    const lookup = (references: readonly string[] = pair.scenarioRefs) =>
      readSfPlannerScenarioWork(native.business, host, scenarios, references, call)
    const read = (references: readonly string[] = pair.scenarioRefs) => readMany.call(observed, references, call)
    const checkValues = (values: Results) => {
      expect(values).toHaveLength(2)
      expect(values.every((value) => value.status === "ok")).toBe(true)
      const actual = values.map((value) => sensitivityOk(value))
      expect(actual.map((value) => value.source.refId)).toEqual(native.sources.map((value) => value.refId))
      expect(actual.map((value) => value.result.knownSubtotal)).toEqual([120, 100])
      expect(actual.every((value) => value.source.kind === "record" && value.result.costCoverage.coverageState === "pending")).toBe(true)
      return actual
    }
    const physical = async <Value>(work: (proof: Proof) => Promise<PortResult<Value>>) => within(async () => {
      const prepared = await root.prepare(call, async () => true, () => true)
      if (!prepared) throw new Error("The actual physical root must be prepared")
      return prepared.run(async () => {
        const proof = root.proof(call), owner = proof && readSfPlannerCalculationRootProof(proof, host, call)
        if (!proof || !owner || !owner.current() || !owner.bytesIdentity) throw new Error("The real native owner is required")
        return work(proof)
      })
    })
    const runFrame = <Value>(proof: Proof, work: () => Promise<PortResult<Value>>) =>
      instance.scope.run(native.sources, call, proof, () => host.revalidate(call), () => true, work, pair.scenarioRefs)

    await deadline.phase("absent-retains-logical-memo", async () => {
      expect(lookup()).toBeUndefined()
      const result = await within(async () => {
        expect(lookup()).toBeUndefined()
        const start = batches
        measuring = true
        try {
          const first = checkValues(await read())
          const afterFirst = batches
          expect(afterFirst - start).toBe(1)
          const second = checkValues(await read())
          expect(second).toEqual(first)
          expect(batches).toBe(afterFirst)
          absentCanonicalBatches = batches - start
          return { status: "ok", value: true }
        } finally { measuring = false }
      })
      expect(sensitivityOk(result)).toBe(true)
      outcomes.push("absent-keeps-original-logical-route")
    })

    await deadline.phase("real-finance-exact-work-and-canonical-reader", async () => {
      const observation = createSfPortfolioComparisonObservation({ authority: native.authority,
        business: native.business, rules: native.portfolio.rules })
      let retained: Lease | undefined
      const result = await within(() => observation.scenarios(pair, call, async () => {
        nativeFinanceWorks++
        const generic = currentSfReadonlySnapshotScope(native.persistence)
        const planner = currentSfPlannerReadonlySnapshotScope(native.persistence)
        expect(!!generic && generic.current()).toBe(true)
        expect(!!planner && planner.current()).toBe(true)
        expect(planner?.identity).toBe(generic?.identity)
        expect(planner?.bytesIdentity).toBe(generic?.bytesIdentity)
        const lease = lookup()
        if (!lease) throw new Error("The actual Finance work must issue its exact private lease")
        retained = lease
        expect(lease.current()).toBe(true)
        expect(readSfPlannerScenarioWork({ ...native.business }, host, scenarios, pair.scenarioRefs, call)).toBeUndefined()
        expect(readSfPlannerScenarioWork(native.business, { ...host }, scenarios, pair.scenarioRefs, call)).toBe(false)
        expect(readSfPlannerScenarioWork(native.business, host, { ...scenarios }, pair.scenarioRefs, call)).toBe(false)
        expect(readSfPlannerScenarioWork(native.business, host, scenarios, pair.scenarioRefs, otherCall)).toBe(false)
        expect(lookup([...pair.scenarioRefs].reverse())).toBeUndefined()
        expect(proofModule.readSfPlannerRecordScenarioWork({ ...instance.scope }, pair.scenarioRefs, call)).toBeUndefined()
        expect(lease.current()).toBe(true)
        const start = batches
        measuring = true
        try {
          const first = checkValues(await read())
          expect(batches - start).toBe(1)
          const second = checkValues(await read())
          const comparable = (values: typeof first) => values.map((value) => ({ ...value, projection: projectionDigest(value.projection) }))
          expect(comparable(second)).toEqual(comparable(first))
          expect(second[0]).not.toBe(first[0])
          expect(batches - start).toBe(2)
          expect(scalarReads).toBe(0)
          expect(lease.current()).toBe(true)
          positiveCanonicalBatches = batches - start
          return { status: "ok", value: true }
        } finally { measuring = false }
      }))
      expect(sensitivityOk(result)).toBe(true)
      if (!retained) throw new Error("The real Finance work did not return")
      expect(retained.current()).toBe(false)
      expect(nativeFinanceWorks).toBe(1)
      expect(instance.readersCurrent()).toBe(true)
      expect(lookup()).toBeUndefined()
      outcomes.push("real-finance-owner", "original-factory-reader", "full-reader-once-per-call",
        "unregistered-scope-absent", "foreign-host-reader-call-refused", "ordered-pair-only", "work-lease-closes")
    })

    await deadline.phase("closed-frame-cannot-be-replaced-during-reader-await", async () => {
      const entered = gate(), release = gate()
      let pending: Promise<Results> | undefined
      let oldLease: Lease | undefined, nextLease: Lease | undefined, values: Results | undefined
      const start = batches
      const result = await physical(async (proof) => {
        const first = await runFrame(proof, async () => {
          const lease = lookup()
          if (!lease) throw new Error("The first actual record frame must be admitted")
          oldLease = lease
          measuring = true
          afterCanonical = async () => { entered.release(); await release.promise }
          pending = read()
          const paused = await Promise.race([entered.promise.then(() => true), pending.then(() => false)])
          if (!paused) throw new Error("The original full reader must reach the controlled pause")
          return { status: "ok", value: true }
        })
        if (first.status !== "ok") return first
        return runFrame(proof, async () => {
          const lease = lookup()
          if (!lease || !oldLease || !pending) throw new Error("The replacement frame and suspended read are required")
          nextLease = lease
          expect(lease.current()).toBe(true)
          expect(oldLease.current()).toBe(false)
          release.release()
          values = await pending
          expect(lease.current()).toBe(true)
          return { status: "ok", value: true }
        })
      }).finally(async () => {
        release.release(); measuring = false; afterCanonical = undefined
        if (pending) await pending
      })
      // Assertions on the refusal live outside run's intentionally absorbing catch.
      expect(sensitivityOk(result)).toBe(true)
      expect(values).toEqual(pair.scenarioRefs.map(() => ({ status: "denied", reason: "portfolio-comparison-invocation-unavailable" })))
      if (!oldLease || !nextLease) throw new Error("Both exact frames must have existed")
      expect(oldLease.current()).toBe(false)
      expect(nextLease.current()).toBe(false)
      replacedFrameBatches = batches - start
      expect(replacedFrameBatches).toBe(1)
      outcomes.push("exact-frame-not-compatible-replacement", "late-read-denied-without-replay")
    })

    await deadline.phase("nested-record-work-poisons-instead-of-replaying", async () => {
      let nested: PortResult<boolean> | undefined, values: Results | undefined
      const start = batches
      const result = await physical((proof) => runFrame(proof, async () => {
        const lease = lookup()
        if (!lease) throw new Error("The frame must be admitted before the nested refusal")
        measuring = true
        afterCanonical = async () => {
          nested = await runFrame(proof, async () => { refusedNestedWorks++; return { status: "ok", value: true } })
        }
        values = await read()
        return { status: "ok", value: true }
      })).finally(() => { measuring = false; afterCanonical = undefined })
      expect(result.status).not.toBe("ok")
      expect(nested).toEqual({ status: "unavailable", reason: "planner-record-proof-unavailable" })
      expect(values).toEqual(pair.scenarioRefs.map(() => ({ status: "denied", reason: "portfolio-comparison-invocation-unavailable" })))
      expect(refusedNestedWorks).toBe(0)
      poisonedFrameBatches = batches - start
      expect(poisonedFrameBatches).toBe(1)
      outcomes.push("reentrant-frame-denied-without-work-or-replay")
    })

    await deadline.phase("ordered-input-remains-current-after-full-reader", async () => {
      const references = [...pair.scenarioRefs]
      let values: Results | undefined
      const start = batches
      const result = await physical((proof) => runFrame(proof, async () => {
        const lease = lookup()
        if (!lease) throw new Error("The native frame must be admitted before input mutation")
        measuring = true
        afterCanonical = () => { references.reverse() }
        values = await read(references)
        return { status: "ok", value: true }
      })).finally(() => { measuring = false; afterCanonical = undefined })
      expect(sensitivityOk(result)).toBe(true)
      expect(references).toEqual([...pair.scenarioRefs].reverse())
      expect(values).toEqual(pair.scenarioRefs.map(() => ({ status: "denied", reason: "portfolio-comparison-invocation-unavailable" })))
      mutatedPairBatches = batches - start
      expect(mutatedPairBatches).toBe(1)
      outcomes.push("caller-pair-change-denied-after-await")
    })
    expect(instance.readersCurrent()).toBe(true)
    expect(root.proof(call)).toBeUndefined()
    expect(currentSfReadonlySnapshotScope(native.persistence)).toBeUndefined()
    expect(lookup()).toBeUndefined()
  } finally { measuring = false; afterCanonical = undefined; await deadline.close() }
  outcomes.push("native-resources-closed")
  const receipt: Receipt = { schema: "sf-planner-scenario-work-v1", qualification: false, pid: process.pid,
    nativeFinanceWorks, positiveCanonicalBatches, absentCanonicalBatches, replacedFrameBatches,
    poisonedFrameBatches, mutatedPairBatches, refusedNestedWorks, outcomes }
  const line = "SF_PLANNER_SCENARIO_WORK_LEASE " + JSON.stringify(receipt)
  expect(Buffer.byteLength(line + "\n", "utf8")).toBeLessThanOrEqual(8_192)
  console.info(line)
}

if (process.env.SF_PLANNER_SCENARIO_WORK_CHILD === "1") {
  test("The exact native scenario work selects the full canonical reader and refuses lost leases without replay",
    nativeScenarioWork, 120_000)
}
