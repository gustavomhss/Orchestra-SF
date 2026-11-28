import { AsyncLocalStorage } from "node:async_hooks"
import { types } from "node:util"
import { digestSfValue } from "../../../../modules/sucafina/Sucafinav1/product/contracts/canonical.ts"
import type { BusinessEvidenceRef, BusinessEvidenceResolution } from "../../../../modules/sucafina/Sucafinav1/product/contracts/business-context.ts"
import type { DomainPortHost, PortResult } from "../../../../modules/sucafina/Sucafinav1/product/contracts/ports.ts"
import type { TrustedDomainContext } from "../../../../modules/sucafina/Sucafinav1/product/contracts/sf-execution.ts"
import { readSfPlannerCalculationRootProof, type SfPlannerCalculationRootProof } from "./planner-calculation-root.ts"
import { sfCanonicalPlannerSourceRuntimeCurrent } from "../../../../modules/sucafina/Sucafinav1/product/integration/source-projections.ts"

type ScenarioWork = Readonly<{ current: () => boolean }> | false | undefined
type ScenarioWorkQuery = (references: readonly string[], call: TrustedDomainContext) => ScenarioWork

type Frame = {
  open: boolean
  invalid: boolean
  call: TrustedDomainContext
  workOpen: boolean
  scenarioRefs?: readonly string[]
  refs: ReadonlySet<string>
  busy: Set<string>
  pending: number
  values: Map<string, BusinessEvidenceResolution>
  authorize: () => Promise<boolean>
  current: () => boolean
}

const recordBootstrap = (() => {
  if (!sfCanonicalPlannerSourceRuntimeCurrent()) return undefined
  const apply = Reflect.apply, mapClear = Map.prototype.clear
  const setClear = Set.prototype.clear, setDelete = Set.prototype.delete
  const getWork = WeakMap.prototype.get, setWork = WeakMap.prototype.set
  const workQueries = new WeakMap<object, ScenarioWorkQuery>()
  return {
    readWork: (scope: object): ScenarioWorkQuery | undefined => apply(getWork, workQueries, [scope]),
    registerWork: (scope: object, query: ScenarioWorkQuery) => { apply(setWork, workQueries, [scope, query]) },
    asyncFunctionPrototype: Object.getPrototypeOf(async () => undefined),
    removeBusy: (value: Set<string>, key: string) => { apply(setDelete, value, [key]) },
    clearBusy: (value: Set<string>) => { apply(setClear, value, []) },
    clearValues: (value: Map<string, BusinessEvidenceResolution>) => { apply(mapClear, value, []) },
  }
})()

/** Read only factory-born work; no caller can register a substitute scope. */
export function readSfPlannerRecordScenarioWork(scope: object, references: readonly string[], call: TrustedDomainContext): ScenarioWork {
  try { return recordBootstrap?.readWork(scope)?.(references, call) } catch { return false }
}

/** Pin factory-born readers before their objects are exposed to callers. */
export function pinSfPlannerRecordReaders(readers: readonly unknown[]) {
  if (!recordBootstrap || !sfCanonicalPlannerSourceRuntimeCurrent()) return () => false
  const pins = readers.map((reader) => {
    if (!reader || typeof reader !== "object" && typeof reader !== "function" || types.isProxy(reader)) return undefined
    const prototype = Object.getPrototypeOf(reader)
    if (prototype !== Object.prototype && prototype !== Function.prototype && prototype !== recordBootstrap.asyncFunctionPrototype) return undefined
    const keys = Reflect.ownKeys(reader)
    const descriptors = keys.map((key) => Object.getOwnPropertyDescriptor(reader, key))
    if (descriptors.some((descriptor) => !descriptor || !Object.hasOwn(descriptor, "value"))) return undefined
    return { reader, prototype, keys, descriptors }
  })
  return () => sfCanonicalPlannerSourceRuntimeCurrent() && pins.every((pin) => {
    if (!pin || types.isProxy(pin.reader) || Object.getPrototypeOf(pin.reader) !== pin.prototype) return false
    const keys = Reflect.ownKeys(pin.reader)
    return keys.length === pin.keys.length && keys.every((key, index) => {
      if (key !== pin.keys[index]) return false
      const current = Object.getOwnPropertyDescriptor(pin.reader, key), before = pin.descriptors[index]!
      return !!current && Object.hasOwn(current, "value") && current.value === before.value &&
        current.enumerable === before.enumerable && current.configurable === before.configurable && current.writable === before.writable
    })
  })
}

/** Reuse completed terminal facts only within one admitted native readonly owner.
 * Authorization is always current; no pending producer or proof survives a phase. */
export function createSfPlannerRecordProofScope(input: { host: DomainPortHost; readersCurrent: () => boolean }) {
  const frames = new AsyncLocalStorage<Frame>()
  const host = input.host, readersCurrent = input.readersCurrent
  const unavailable = () => ({ status: "unavailable", reason: "planner-record-proof-unavailable" } as const)
  const terminal = (ref: BusinessEvidenceRef) => ref.kind === "record" && ref.target.surface === "planner" &&
    ref.target.recordType === "planner-version" && !!ref.target.period
  const observe = async (ref: BusinessEvidenceRef, call: TrustedDomainContext,
    readCanonical: () => Promise<BusinessEvidenceResolution>): Promise<BusinessEvidenceResolution> => {
    const frame = frames.getStore()
    if (!frame) return readCanonical()
    const refused = (): BusinessEvidenceResolution => {
      frame.invalid = true
      return { state: "unavailable", ref: structuredClone(ref), accessRevision: call.binding.accessRevision, checkedAt: new Date().toISOString() }
    }
    let captured: BusinessEvidenceRef, key: string, admitted: boolean
    try {
      if (frame.call !== call || !frame.current() || !terminal(ref)) return refused()
      captured = structuredClone(ref)
      key = digestSfValue(captured)
      admitted = frame.refs.has(key)
    } catch { return refused() }
    const current = () => {
      try { return frame.current() && frame.call === call && digestSfValue(ref) === key && digestSfValue(captured) === key }
      catch { frame.invalid = true; return false }
    }
    if (!admitted) {
      if (!current()) return refused()
      frame.pending++
      let settled = false
      // This is the complete original callback, outside the inspection catch.
      // It keeps its return/exception and concurrency; no result is retained.
      try {
        const value = await readCanonical()
        settled = true
        return current() ? value : refused()
      } finally {
        frame.pending--
        if (!settled && !current()) frame.invalid = true
      }
    }
    let entered = false
    try {
      if (frame.busy.has(key)) return refused()
      frame.busy.add(key)
      entered = true
      if (!await frame.authorize() || !current()) return refused()
      const existing = frame.values.get(key)
      if (existing) return structuredClone(existing)
      const result = await readCanonical()
      if (!current()) return refused()
      const value = structuredClone(result), resultDigest = digestSfValue(value)
      if (value.state !== "fresh" || !value.currentRef || !value.authorizedProjection || value.accessRevision !== call.binding.accessRevision ||
        digestSfValue(value.ref) !== key || digestSfValue(value.currentRef) !== key) return refused()
      if (!await frame.authorize() || !current() || resultDigest !== digestSfValue(result)) return refused()
      // Keep the producer's timestamps and bytes. Reauthorization is separate
      // from the completed observation and never pretends a new source read ran.
      frame.values.set(key, value)
      return structuredClone(value)
    } catch { return refused() }
    finally { if (entered && recordBootstrap) recordBootstrap.removeBusy(frame.busy, key) }
  }
  // A lease belongs to this exact admitted work, never just compatible owner fields.
  // An absent lease preserves the caller's original route; a lost lease cannot do so.
  const readScenarioWork: ScenarioWorkQuery = (references, call) => {
    const frame = frames.getStore()
    if (!frame) return undefined
    if (!frame.workOpen || frame.call !== call || !frame.current()) return false
    const pair = frame.scenarioRefs
    if (!pair || references.length !== 2 || references[0] !== pair[0] || references[1] !== pair[1]) return undefined
    const integrity = { failed: false }
    return Object.freeze({ current: () => {
      if (integrity.failed) return false
      try {
        const valid = frame.workOpen && frames.getStore() === frame && frame.call === call &&
          references.length === 2 && references[0] === pair[0] && references[1] === pair[1] && frame.current()
        if (!valid) integrity.failed = true
        return valid
      } catch { integrity.failed = true; return false }
    } })
  }
  const run = async <Value>(refs: readonly BusinessEvidenceRef[], call: TrustedDomainContext,
    proof: SfPlannerCalculationRootProof | undefined, authorize: () => Promise<boolean>, unchanged: () => boolean,
    work: () => Promise<PortResult<Value>>, scenarioRefs?: readonly string[]): Promise<PortResult<Value>> => {
    const parent = frames.getStore()
    if (parent) { parent.invalid = true; return unavailable() }
    try {
      // Opaque/older compositions retain every original producer. Once an owner
      // is admitted, failure never replays that producer outside its scope.
      if (!proof) return await work()
      const owner = readSfPlannerCalculationRootProof(proof, host, call)
      if (!owner || !owner.current() || !unchanged()) return unavailable()
      const cleanup = recordBootstrap
      if (!readersCurrent() || !cleanup) return await work()
      if (!refs.length || !refs.every(terminal)) return unavailable()
      const refsDigest = digestSfValue(refs), admitted = new Set(refs.map((ref) => digestSfValue(ref)))
      const frame: Frame = { open: true, invalid: false, call, workOpen: false,
        scenarioRefs: scenarioRefs?.length === 2 && scenarioRefs.every((reference) => typeof reference === "string" && !!reference) && scenarioRefs[0] !== scenarioRefs[1]
          ? Object.freeze([...scenarioRefs]) : undefined,
        refs: admitted, busy: new Set(), pending: 0, values: new Map(), authorize,
        current: () => {
          if (frame.invalid) return false
          try {
            const valid = frame.open && frames.getStore() === frame && input.host === host && input.readersCurrent === readersCurrent &&
              readersCurrent() && owner.current() && unchanged() && digestSfValue(refs) === refsDigest
            if (!valid) frame.invalid = true
            return valid
          } catch { frame.invalid = true; return false }
        } }
      try {
        return await frames.run(frame, async () => {
          if (!frame.current()) return unavailable()
          frame.workOpen = true
          const result = await work()
          frame.workOpen = false
          return frame.current() && frame.busy.size === 0 && frame.pending === 0 ? result : unavailable()
        })
      } finally { frame.workOpen = false; frame.open = false; cleanup.clearValues(frame.values); cleanup.clearBusy(frame.busy) }
    } catch { return unavailable() }
  }
  const scope = { observe, run }
  recordBootstrap?.registerWork(scope, readScenarioWork)
  return scope
}
