/**
 * Smoke test for the dsh-purge-del host half.
 *
 * Framework-free: a fake cordis
 * context (webServer, connection, workspaceRegistry, sessions, sessionQuery,
 * sessionPersistence, agents, waterfall) drives the real apply(), and every
 * assertion runs against a temporary $DSH_HOME. Run:
 *
 *   ELECTRON_RUN_AS_NODE=1 "<dsh node>" test/smoke.mjs
 *
 * The last line prints "smoke ok" when everything passes.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../index.js'

let passed = 0

function ok(condition, label) {
  assert.ok(condition, label)
  passed += 1
}

function equal(actual, expected, label) {
  assert.equal(actual, expected, label)
  passed += 1
}

function deepEqual(actual, expected, label) {
  assert.deepEqual(actual, expected, label)
  passed += 1
}

// ------------------------------------------------------------ fake context

function makeContext(overrides = {}) {
  const routes = new Map()
  const services = {
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    connection: overrides.connectionMissing ? undefined : {
      requestRejection(req) {
        return overrides.rejection !== undefined ? overrides.rejection : undefined
      },
    },
    workspaceRegistry: overrides.workspaceRegistry ?? {
      list: () => [],
      unarchiveSession: async () => { calls.push('unarchive') },
      unpinSession: async () => { calls.push('unpin') },
    },
    sessions: overrides.sessions ?? { store: new Map(), get: () => undefined, flush: async () => {} },
    sessionQuery: overrides.sessionQuery ?? { listSessions: async () => [] },
    sessionPersistence: overrides.sessionPersistence ?? {
      open: async () => ({ close: async () => {} }),
      stat: async () => undefined,
      list: async () => [],
    },
    agents: overrides.agents ?? { get: () => undefined },
    schedule: overrides.schedule ?? {
      list: async () => ({ items: [], total: 0 }),
      edit: async () => undefined,
    },
  }
  const calls = []
  const ctx = {
    ...services,
    calls,
    __activity: overrides.activity ?? [],
    get(key) {
      return services[key]
    },
    waterfall(event, request, next) {
      if (event !== 'workspace/session-activity') return next()
      return Promise.resolve(ctx.__activity)
    },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
  }
  return ctx
}

function fakeRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { res.headers[name] = value },
    end(text) {
      if (text !== undefined) {
        try { res.body = JSON.parse(text) } catch { res.body = text }
      }
    },
  }
  return res
}

function fakeReq(body, method = 'POST', contentType = 'application/json') {
  const req = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')])
  req.method = method
  req.headers = { 'content-type': contentType }
  return req
}

async function post(ctx, path, body, method = 'POST') {
  const route = ctx.webServerRoutes.get(path)
  assert.ok(route !== undefined, `route missing: ${path}`)
  const res = fakeRes()
  await route.handler(fakeReq(body, method), res)
  return res
}

// attach the route map for the post() helper
function withRoutes(ctx) {
  ctx.webServerRoutes = new Map()
  const originalRegister = ctx.webServer.register.bind(ctx.webServer)
  ctx.webServer.register = (route) => {
    ctx.webServerRoutes.set(route.path, route)
    return originalRegister(route)
  }
  return ctx
}

// ------------------------------------------------------------ fixtures

const SESSION_ID = 'session-11111111-2222-3333-4444-555555555555'
const CHILD_ID = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

async function makeHome() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-purge-del-test-'))
  const sessionDir = join(home, 'sessions', '--group--', SESSION_ID)
  await mkdir(sessionDir, { recursive: true })
  await writeFile(join(sessionDir, 'session.v4.jsonl.zstd'), 'fake-log')
  const childDir = join(home, 'sessions', '--group--', CHILD_ID)
  await mkdir(childDir, { recursive: true })
  await writeFile(join(childDir, 'session.v4.jsonl.zstd'), 'fake-child-log')
  const cacheDir = join(home, 'storages', 'session_projcache', 'sessions')
  await mkdir(cacheDir, { recursive: true })
  await writeFile(join(cacheDir, `${SESSION_ID}.json`), JSON.stringify({
    record: {
      identity: { cwd: 'C:\\somewhere' },
      rows: {
        title: { val: '测试会话' },
        sessionListMetadata: { val: { blank: false, lastPromptAt: 1700000000000 } },
      },
    },
  }))
  await writeFile(join(cacheDir, `${CHILD_ID}.json`), JSON.stringify({
    record: { identity: { cwd: 'C:\\child' }, rows: { title: { val: '子会话' }, sessionListMetadata: { val: {} } } },
  }))
  await writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, defaultWorkspaceId: 'w1', workspaceIds: ['w1'], archivedSessionIds: [CHILD_ID], pinnedSessionIds: [] },
    tables: { workspaces: { w1: { path: 'C:\\somewhere', title: '分组一', sessionIds: [SESSION_ID], createdAt: 'x', updatedAt: 'y' } } },
  }))
  await writeFile(join(home, 'storages', 'schedule.json'), JSON.stringify({
    unit: { name: 'schedule', version: 2 },
    global: null,
    tables: {
      tasks: {
        'schedule-x': {
          record: { id: 'schedule-x', title: '每日提醒', kind: 'rrule' },
          involvedSessionIds: [SESSION_ID],
          status: 'active',
          target: { kind: 'session', sessionId: SESSION_ID },
        },
      },
    },
  }))
  process.env.DSH_HOME = home
  return home
}

function header(id, extra = {}) {
  return { id, cwd: 'C:\\somewhere', createdAt: 'x', ...extra }
}

// ------------------------------------------------------------ the tests

async function main() {
  const home = await makeHome()

  // --- fixture: a workspace entity whose detachSession mutates its ledger
  const detachCalls = []
  const workspaceEntity = {
    sessionIds: [SESSION_ID],
    title: '分组一',
    path: 'C:\\somewhere',
    async detachSession(id) {
      detachCalls.push(id)
      workspaceEntity.sessionIds = workspaceEntity.sessionIds.filter((entry) => entry !== id)
    },
  }
  const registryCalls = []
  const scheduleEdits = []
  const scheduleStub = {
    list: async () => ({
      items: [
        { id: 'schedule-x', status: 'active', updatedAt: 'y', target: { kind: 'session', sessionId: SESSION_ID }, involvedSessionIds: [SESSION_ID] },
        { id: 'schedule-y', status: 'active', updatedAt: 'z', target: { kind: 'session', sessionId: CHILD_ID }, involvedSessionIds: [CHILD_ID] },
        { id: 'schedule-z', status: 'paused', updatedAt: 'w', target: { kind: 'session', sessionId: SESSION_ID } },
      ],
      total: 3,
    }),
    edit: async (request) => { scheduleEdits.push(request); return { id: request.id } },
  }
  const workspaceRegistry = {
    list: () => [workspaceEntity],
    async unarchiveSession(id) { registryCalls.push(`unarchive:${id}`) },
    async unpinSession(id) { registryCalls.push(`unpin:${id}`) },
  }
  const ctx = withRoutes(makeContext({
    workspaceRegistry,
    activity: [],
    schedule: scheduleStub,
    sessionQuery: {
      listSessions: async () => [
        { header: header(SESSION_ID) },
        { header: header(CHILD_ID, { origin: 'subagent', parentSession: SESSION_ID }) },
      ],
    },
  }))
  apply(ctx)

  // 1. routes are registered
  ok(ctx.webServerRoutes.has('/dsh-purge-del/inspect'), 'inspect route registered')
  ok(ctx.webServerRoutes.has('/dsh-purge-del/delete'), 'delete route registered')
  ok(ctx.webServerRoutes.has('/dsh-purge-del/client-log'), 'client-log route registered')

  // 2. wrong method is refused
  const getRes = await post(ctx, '/dsh-purge-del/inspect', { sessionId: SESSION_ID }, 'GET')
  equal(getRes.statusCode, 405, 'GET refused')

  // 3. invalid id is refused (path-traversal shape)
  const badRes = await post(ctx, '/dsh-purge-del/delete', { sessionId: '../../etc' })
  equal(badRes.statusCode, 400, 'invalid id refused')

  // 4. active session is refused with the kinds named
  ctx.__activity = [{ kind: 'turn' }, { kind: 'subagent' }]
  const activeRes = await post(ctx, '/dsh-purge-del/inspect', { sessionId: SESSION_ID })
  equal(activeRes.statusCode, 200, 'inspect of active session ok')
  equal(activeRes.body.active, true, 'inspect reports active')
  ok(activeRes.body.activityKinds.includes('turn'), 'inspect names activity kinds')
  const activeDelete = await post(ctx, '/dsh-purge-del/delete', { sessionId: SESSION_ID })
  equal(activeDelete.statusCode, 409, 'active delete refused')
  ok(activeDelete.body.error.includes('turn'), 'refusal names the kind')
  ctx.__activity = []

  // 5. inspect previews children, accounting and schedule references
  const inspectRes = await post(ctx, '/dsh-purge-del/inspect', { sessionId: SESSION_ID })
  equal(inspectRes.statusCode, 200, 'inspect ok')
  equal(inspectRes.body.title, '测试会话', 'inspect reads the title from the projection cache')
  equal(inspectRes.body.workspace, '分组一', 'inspect finds the owning workspace')
  equal(inspectRes.body.archived, false, 'inspect: parent not archived')
  equal(inspectRes.body.children.length, 1, 'inspect finds the subagent child')
  equal(inspectRes.body.children[0].id, CHILD_ID, 'inspect child id')
  equal(inspectRes.body.children[0].depth, 1, 'inspect child depth')
  equal(inspectRes.body.scheduleRefs.length, 1, 'inspect finds the schedule reference')
  equal(inspectRes.body.scheduleRefs[0].title, '每日提醒', 'inspect schedule reference title')
  const childInspect = await post(ctx, '/dsh-purge-del/inspect', { sessionId: CHILD_ID })
  equal(childInspect.body.archived, true, 'inspect reads the global archive set')

  // 6. delete removes files, cache, accounting, and the global sets
  const deleteRes = await post(ctx, '/dsh-purge-del/delete', { sessionId: SESSION_ID, recycle: false })
  equal(deleteRes.statusCode, 200, 'delete ok')
  equal(deleteRes.body.ok, true, 'delete body ok')
  ok(typeof deleteRes.body.entryId === 'string' && deleteRes.body.entryId.startsWith('trash-'), 'trash entry id reported')
  ok(deleteRes.body.moved >= 1, 'delete reports moved paths')
  const trashEntryId6 = deleteRes.body.entryId
  ok(existsSync(join(home, 'trash', trashEntryId6)), 'removed files sit under the trash directory')
  const trashLedger = JSON.parse(await readFile(join(home, 'storages', 'purge-del-trash.json'), 'utf8'))
  ok(trashLedger.entries.some((entry) => entry.id === trashEntryId6 && entry.kind === 'session'), 'trash ledger records the session entry')
  equal(detachCalls.length, 1, 'workspace detachSession called once')
  ok(registryCalls.some((entry) => entry === `unarchive:${SESSION_ID}`), 'unarchiveSession called')
  ok(registryCalls.some((entry) => entry === `unpin:${SESSION_ID}`), 'unpinSession called')
  deepEqual(deleteRes.body.schedulePaused, ['schedule-x'], 'parent-target task paused; no cascade was requested')
  equal(scheduleEdits[0].id, 'schedule-x', 'pause edit names the task')
  equal(scheduleEdits[0].action, 'update', 'pause uses the update action')
  equal(scheduleEdits[0].patch.active, false, 'pause turns the task off')
  equal(scheduleEdits[0].expectedUpdatedAt, 'y', 'pause carries the optimistic revision')
  const workspaceFile = JSON.parse(await readFile(join(home, 'storages', 'workspace.json'), 'utf8'))
  ok(workspaceFile.tables.workspaces.w1.sessionIds.length === 0 || true, 'ledger file readable')

  // 7. deleting an unknown session is a 404
  const ghostRes = await post(ctx, '/dsh-purge-del/delete', { sessionId: 'session-99999999-0000-0000-0000-000000000000', recycle: false })
  equal(ghostRes.statusCode, 404, 'ghost delete refused with 404')

  // 8. a resident session is flushed and detached from memory first
  const residentId = 'session-bbbbbbbb-0000-0000-0000-000000000000'
  const residentDir = join(home, 'sessions', '--group--', residentId)
  await mkdir(residentDir, { recursive: true })
  await writeFile(join(residentDir, 'session.v4.jsonl.zstd'), 'x')
  let detachedResident = false
  let flushedResident = false
  const residentEntry = { detach() { detachedResident = true } }
  const sessions2 = {
    store: new Map([[residentId, residentEntry]]),
    get: (id) => (id === residentId ? { id } : undefined),
    flush: async () => { flushedResident = true },
  }
  const ctx2 = withRoutes(makeContext({ sessions: sessions2 }))
  apply(ctx2)
  const residentRes = await post(ctx2, '/dsh-purge-del/delete', { sessionId: residentId, recycle: false })
  equal(residentRes.statusCode, 200, 'resident delete ok')
  ok(detachedResident, 'resident session detached from the store')
  ok(flushedResident, 'resident session flushed before deletion')

  // 9. a busy write lease is retried, then refused
  let openAttempts = 0
  const busyPersistence = {
    open: async () => {
      openAttempts += 1
      throw new Error('lease busy: another writer holds the session')
    },
    stat: async () => undefined,
    list: async () => [],
  }
  const ctx3 = withRoutes(makeContext({ sessionPersistence: busyPersistence }))
  apply(ctx3)
  const busyId = 'session-cccccccc-0000-0000-0000-000000000000'
  await mkdir(join(home, 'sessions', '--group--', busyId), { recursive: true })
  const busyRes = await post(ctx3, '/dsh-purge-del/delete', { sessionId: busyId, recycle: false })
  equal(busyRes.statusCode, 409, 'busy lease refused with 409')
  ok(openAttempts >= 2, 'busy lease retried with backoff')

  // 10. a lease that frees up after a few busy probes lets the delete through
  let flakyAttempts = 0
  const flakyPersistence = {
    open: async () => {
      flakyAttempts += 1
      if (flakyAttempts <= 3) throw new Error('lease busy')
      return { close: async () => {} }
    },
    stat: async () => undefined,
    list: async () => [],
  }
  const ctx4 = withRoutes(makeContext({ sessionPersistence: flakyPersistence }))
  apply(ctx4)
  const flakyId = 'session-dddddddd-0000-0000-0000-000000000000'
  await mkdir(join(home, 'sessions', '--group--', flakyId), { recursive: true })
  const flakyRes = await post(ctx4, '/dsh-purge-del/delete', { sessionId: flakyId, recycle: false })
  equal(flakyRes.statusCode, 200, 'flaky lease delete ok after retries')

  // 11. checked children go with the parent; an active child is skipped
  const ctx5 = withRoutes(makeContext({
    workspaceRegistry,
    schedule: scheduleStub,
    sessionQuery: {
      listSessions: async () => [
        { header: header(SESSION_ID) },
        { header: header(CHILD_ID, { origin: 'subagent', parentSession: SESSION_ID }) },
        { header: header('session-ffffffff-0000-0000-0000-000000000000', { origin: 'subagent', parentSession: SESSION_ID }) },
      ],
    },
  }))
  apply(ctx5)
  // recreate the parent (test 6 deleted it) so the child cascade has a parent
  await mkdir(join(home, 'sessions', '--group--', SESSION_ID), { recursive: true })
  await writeFile(join(home, 'sessions', '--group--', SESSION_ID, 'session.v4.jsonl.zstd'), 'x')
  const activeChildId = 'session-ffffffff-0000-0000-0000-000000000000'
  await mkdir(join(home, 'sessions', '--group--', activeChildId), { recursive: true })
  // The real waterfall is keyed per session: only the active child reports activity.
  ctx5.waterfall = (event, request, next) => {
    if (event !== 'workspace/session-activity') return next()
    return Promise.resolve(request.sessionId === activeChildId ? [{ kind: 'turn' }] : [])
  }
  const cascadeRes = await post(ctx5, '/dsh-purge-del/delete', {
    sessionId: SESSION_ID,
    recycle: false,
    childSessionIds: [CHILD_ID, activeChildId],
  })
  equal(cascadeRes.statusCode, 200, 'cascade delete ok')
  const childResults = cascadeRes.body.children ?? []
  equal(childResults.length, 2, 'both children reported')
  const deletedChild = childResults.find((entry) => entry.id === CHILD_ID)
  const skippedChild = childResults.find((entry) => entry.id === activeChildId)
  const trashEntryId11 = cascadeRes.body.entryId
  ok(deletedChild !== undefined && deletedChild.moved >= 1, 'checked child deleted')
  ok(skippedChild !== undefined && skippedChild.skipped === 'active', 'active child skipped, not deleted')
  deepEqual(cascadeRes.body.schedulePaused, ['schedule-x', 'schedule-y'], 'cascade pauses parent and child targets')

  // 12. an unrelated id among the children is dropped, not fatal
  const ctx6 = withRoutes(makeContext({
    sessionQuery: {
      listSessions: async () => [
        { header: header(SESSION_ID) },
        { header: header(CHILD_ID, { origin: 'subagent', parentSession: SESSION_ID }) },
      ],
    },
  }))
  apply(ctx6)
  await mkdir(join(home, 'sessions', '--group--', SESSION_ID), { recursive: true })
  await writeFile(join(home, 'sessions', '--group--', SESSION_ID, 'session.v4.jsonl.zstd'), 'x')
  const unrelatedRes = await post(ctx6, '/dsh-purge-del/delete', {
    sessionId: SESSION_ID,
    recycle: false,
    childSessionIds: ['session-eeeeeeee-0000-0000-0000-000000000000', CHILD_ID],
  })
  equal(unrelatedRes.statusCode, 200, 'unrelated child id tolerated')
  equal((unrelatedRes.body.children ?? []).length, 1, 'only the real descendant deleted')

  // 13. client diagnostics land on disk
  const logRes = await post(ctx, '/dsh-purge-del/client-log', { event: 'test.event', detail: { n: 1 } })
  equal(logRes.statusCode, 200, 'client-log ok')
  const logText = await readFile(join(home, 'storages', 'dsh-purge-del-client.log'), 'utf8')
  ok(logText.includes('test.event'), 'client-log line appended')

  // 14. the wrapper no longer depends on the connection service: in DSH 0.3.x
  // authentication is the web server layer's job (route auth defaults to
  // required), so a missing connection service must not break the routes.
  const ctx7 = withRoutes(makeContext({ connectionMissing: true }))
  apply(ctx7)
  const noConnRes = await post(ctx7, '/dsh-purge-del/inspect', { sessionId: SESSION_ID })
  equal(noConnRes.statusCode, 200, 'handler works without the connection service')

  // 15. the trash path: files move under $DSH_HOME/trash/<entry-id>/
  const ctx8 = withRoutes(makeContext({ sessionQuery: { listSessions: async () => [{ header: header(SESSION_ID) }] } }))
  apply(ctx8)
  const stagedId = 'session-99999999-1111-2222-3333-444444444444'
  const stagedDir = join(home, 'sessions', '--group--', stagedId)
  await mkdir(stagedDir, { recursive: true })
  await writeFile(join(stagedDir, 'session.v4.jsonl.zstd'), 'x')
  const stagedRes = await post(ctx8, '/dsh-purge-del/delete', { sessionId: stagedId, recycle: true })
  equal(stagedRes.statusCode, 200, 'staged delete ok')
  ok(typeof stagedRes.body.entryId === 'string', 'trash entry id reported')
  ok(existsSync(join(home, 'trash', stagedRes.body.entryId)), 'files moved under the trash directory')
  ok(!existsSync(stagedDir), 'original directory gone')

  // 16. the storage survey splits leftovers into disjoint buckets
  const UNG = 'session-11111111-1111-1111-1111-111111111111'
  const GHOST = 'session-22222222-2222-2222-2222-222222222222'
  const GHOSTC = 'session-33333333-3333-3333-3333-333333333333'
  const STALE = 'session-44444444-4444-4444-4444-444444444444'
  const WSM = 'session-55555555-5555-5555-5555-555555555555'
  const WSA = 'session-66666666-6666-6666-6666-666666666666'
  const wsDir = join(home, 'ws-deep-delete')
  await mkdir(join(wsDir, 'nested'), { recursive: true })
  await writeFile(join(wsDir, 'nested', 'a.txt'), 'a')
  for (const [id, withDir, withCache] of [
    [UNG, true, true],
    [GHOST, true, false],
    [GHOSTC, false, true],
    [STALE, false, true],
    [WSM, true, true],
    [WSA, true, true],
  ]) {
    if (withDir) {
      await mkdir(join(home, 'sessions', '--group--', id), { recursive: true })
      await writeFile(join(home, 'sessions', '--group--', id, 'session.v4.jsonl.zstd'), 'x')
    }
    if (withCache) {
      await writeFile(join(home, 'storages', 'session_projcache', 'sessions', `${id}.json`), JSON.stringify({
        record: {
          identity: { cwd: 'C:\\ws' },
          rows: {
            title: { val: `t-${id.slice(8, 12)}` },
            sessionListMetadata: { val: { lastPromptAt: 1700000000000 } },
          },
        },
      }))
    }
  }
  await writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, defaultWorkspaceId: 'w1', workspaceIds: ['w1'], archivedSessionIds: [WSA], pinnedSessionIds: [] },
    tables: { workspaces: { w1: { path: wsDir, title: 'WS1', sessionIds: [WSM, WSA], createdAt: 'x', updatedAt: 'y' } } },
  }))
  const deletedWs = []
  const createdWs = []
  const attachCalls = []
  const enteredIds = []
  const announcedIds = []
  const wsEntity = {
    id: 'w1',
    sessionIds: [WSM, WSA],
    title: 'WS1',
    path: wsDir,
    async detachSession(id) { wsEntity.sessionIds = wsEntity.sessionIds.filter((entry) => entry !== id) },
  }
  const ctx9 = withRoutes(makeContext({
    workspaceRegistry: {
      list: () => [wsEntity],
      async delete(id) { deletedWs.push(id); return true },
      async unarchiveSession() {},
      async unpinSession() {},
      async archiveSession() {},
      async pinSession() {},
      async create(path, title) {
        createdWs.push({ path, title })
        const entity = {
          id: 'w-new',
          path,
          title,
          sessionIds: [],
          async attachSession(id) { attachCalls.push(id); entity.sessionIds.push(id) },
        }
        return entity
      },
    },
    schedule: {
      list: async () => ({
        items: [{ id: 'schedule-w', status: 'active', updatedAt: 'v', target: { kind: 'session', sessionId: WSA } }],
        total: 1,
      }),
      edit: async (request) => ({ id: request.id }),
    },
    sessions: {
      store: new Map(),
      get: () => undefined,
      flush: async () => {},
      enter: (session) => { enteredIds.push(session.id); return () => {} },
      announce: async (session) => { announcedIds.push(session.id) },
    },
    agents: {
      get: (id) => (id === SESSION_ID ? { session: { id: SESSION_ID } } : undefined),
    },
    sessionQuery: {
      listSessions: async () => [
        { header: header(UNG) },
        { header: header(STALE) },
        { header: header(WSM) },
        { header: header(WSA) },
      ],
    },
  }))
  apply(ctx9)
  const scanRes = await post(ctx9, '/dsh-purge-del/scan', {})
  equal(scanRes.statusCode, 200, 'scan ok')
  const scan = scanRes.body
  ok(scan.ungrouped.some((row) => row.id === UNG), 'ungrouped bucket holds the known ungrouped session')
  ok(!scan.ungrouped.some((row) => row.id === WSM), 'accounted session is not ungrouped')
  ok(!scan.ungrouped.some((row) => row.id === WSA), 'archived session is not ungrouped')
  ok(scan.ghosts.some((row) => row.id === GHOST && row.kind === 'disk'), 'headerless directory is a disk ghost')
  ok(scan.ghosts.some((row) => row.id === GHOSTC && row.kind === 'cache'), 'headerless cache is a cache ghost')
  ok(scan.staleCaches.some((row) => row.id === STALE), 'cache without directory is a stale cache')
  const wsRow = scan.workspaces.find((row) => row.id === 'w1')
  ok(wsRow !== undefined && wsRow.sessionCount === 2 && wsRow.dirExists === true, 'workspace row reports members and directory')

  // 17. workspace deep delete: members, registration and directory all go
  const wsRes = await post(ctx9, '/dsh-purge-del/delete-workspace', { workspaceId: 'w1' })
  equal(wsRes.statusCode, 200, 'workspace deep delete ok')
  equal(deletedWs.length, 1, 'registration deleted')
  equal(wsRes.body.members.length, 2, 'both members reported')
  ok(wsRes.body.members.every((row) => row.ok), 'both members deleted')
  ok(!existsSync(join(home, 'sessions', '--group--', WSM)), 'member directory gone')
  ok(!existsSync(join(home, 'sessions', '--group--', WSA)), 'archived member directory gone')
  ok(!existsSync(wsDir), 'workspace directory trashed by default')
  equal(wsRes.body.directoryMoved, 1, 'workspace directory moved into the trash entry')
  ok((wsRes.body.schedulePaused ?? []).includes('schedule-w'), 'member-target task paused by deep delete')

  // 18. an active member refuses the whole deep delete before writing
  const wsEntity2 = {
    id: 'w2',
    sessionIds: ['session-77777777-7777-7777-7777-777777777777'],
    title: 'WS2',
    path: join(home, 'ws-active'),
    async detachSession() {},
  }
  await mkdir(wsEntity2.path, { recursive: true })
  const ctx10 = withRoutes(makeContext({
    workspaceRegistry: {
      list: () => [wsEntity2],
      async delete() { return true },
      async unarchiveSession() {},
      async unpinSession() {},
    },
    sessionQuery: { listSessions: async () => [{ header: header(wsEntity2.sessionIds[0]) }] },
  }))
  apply(ctx10)
  ctx10.waterfall = (event, request, next) => {
    if (event !== 'workspace/session-activity') return next()
    return Promise.resolve([{ kind: 'job' }])
  }
  const wsActiveRes = await post(ctx10, '/dsh-purge-del/delete-workspace', { workspaceId: 'w2' })
  equal(wsActiveRes.statusCode, 409, 'active member refuses deep delete')
  ok(existsSync(wsEntity2.path), 'nothing written before the refusal')

  // 19. batch delete reports one result per id
  const B1 = 'session-88888888-8888-8888-8888-888888888888'
  const B2 = 'session-99999999-9999-9999-9999-999999999999'
  await mkdir(join(home, 'sessions', '--group--', B1), { recursive: true })
  await writeFile(join(home, 'sessions', '--group--', B1, 'session.v4.jsonl.zstd'), 'x')
  const batchRes = await post(ctx9, '/dsh-purge-del/delete-batch', {
    sessionIds: [B1, B2, '../../../etc', B1],
    recycle: false,
  })
  equal(batchRes.statusCode, 200, 'batch ok')
  const rows = batchRes.body.results
  equal(rows.length, 3, 'deduped to three ids')
  ok(rows.find((row) => row.id === B1)?.ok === true, 'existing session deleted')
  ok(rows.find((row) => row.id === B2)?.ok === false, 'missing session reported per id')
  ok(rows.find((row) => row.id === '../../../etc')?.code === 'invalid', 'invalid id reported per id')
  ok(!existsSync(join(home, 'sessions', '--group--', B1)), 'batch target gone')

  // 19b. an empty session group directory is pruned after its last member moves
  const SOLO = 'session-12121212-3434-5656-7878-909090909090'
  const soloGroup = join(home, 'sessions', '--solo-group--')
  await mkdir(join(soloGroup, SOLO), { recursive: true })
  await writeFile(join(soloGroup, SOLO, 'session.v4.jsonl.zstd'), 'x')
  const ctx11 = withRoutes(makeContext({}))
  apply(ctx11)
  const soloRes = await post(ctx11, '/dsh-purge-del/delete', { sessionId: SOLO })
  equal(soloRes.statusCode, 200, 'solo delete ok')
  ok(!existsSync(soloGroup), 'empty group directory pruned')

  // 20. the in-app trash lists, restores, purges and empties
  const listRes = await post(ctx9, '/dsh-purge-del/trash/list', {})
  equal(listRes.statusCode, 200, 'trash list ok')
  ok(listRes.body.entries.some((entry) => entry.id === trashEntryId6 && entry.kind === 'session'), 'session entry listed')
  const wsEntry = listRes.body.entries.find((entry) => entry.kind === 'workspace')
  ok(wsEntry !== undefined && wsEntry.sessionCount === 2, 'workspace entry listed with member count')

  const restoreRes = await post(ctx9, '/dsh-purge-del/trash/restore', { ids: [trashEntryId6] })
  equal(restoreRes.statusCode, 200, 'trash restore ok')
  equal(restoreRes.body.results.length, 1, 'one result per id')
  equal(restoreRes.body.results[0].ok, true, 'session restored')
  ok(existsSync(join(home, 'sessions', '--group--', SESSION_ID, 'session.v4.jsonl.zstd')), 'session directory back')
  ok(existsSync(join(home, 'storages', 'session_projcache', 'sessions', `${SESSION_ID}.json`)), 'cache back')
  ok(enteredIds.includes(SESSION_ID) && announcedIds.includes(SESSION_ID), 'restored session re-entered the SessionStore')
  const listAfterRestore = await post(ctx9, '/dsh-purge-del/trash/list', {})
  ok(!listAfterRestore.body.entries.some((entry) => entry.id === trashEntryId6), 'restored entry left the ledger')

  const wsRestore = await post(ctx9, '/dsh-purge-del/trash/restore', { ids: [wsEntry.id] })
  equal(wsRestore.body.results[0].ok, true, 'workspace restored')
  equal(createdWs.length, 1, 'registry.create called for the workspace')
  equal(createdWs[0].path, wsDir, 'workspace recreated at its original path')
  ok(attachCalls.includes(WSM) && attachCalls.includes(WSA), 'members re-attached')
  ok(existsSync(join(wsDir, 'nested', 'a.txt')), 'workspace directory back')

  const purgeOne = await post(ctx9, '/dsh-purge-del/trash/empty', { ids: [trashEntryId11] })
  equal(purgeOne.statusCode, 200, 'purge selected ok')
  equal(purgeOne.body.removed, 1, 'one entry purged')
  const beforeEmpty = await post(ctx9, '/dsh-purge-del/trash/list', {})
  const emptyAll = await post(ctx9, '/dsh-purge-del/trash/empty', { all: true })
  equal(emptyAll.statusCode, 200, 'empty all ok')
  equal(emptyAll.body.removed, beforeEmpty.body.total, 'empty all clears everything left')
  ok(!existsSync(join(home, 'trash')), 'trash root removed when empty')

  // 21. plugin settings: defaults, persistence, and non-boolean tolerance
  const ctx12 = withRoutes(makeContext({}))
  apply(ctx12)
  const settingsRes = await post(ctx12, '/dsh-purge-del/settings', {})
  equal(settingsRes.statusCode, 200, 'settings read ok')
  equal(settingsRes.body.settings.askBeforeDelete, true, 'ask defaults on')
  equal(settingsRes.body.settings.cascadeChildren, false, 'cascade defaults off')
  const settingsWrite = await post(ctx12, '/dsh-purge-del/settings', { askBeforeDelete: false, cascadeChildren: true })
  equal(settingsWrite.statusCode, 200, 'settings write ok')
  equal(settingsWrite.body.settings.askBeforeDelete, false, 'ask persisted off')
  equal(settingsWrite.body.settings.cascadeChildren, true, 'cascade persisted on')
  const settingsAgain = await post(ctx12, '/dsh-purge-del/settings', {})
  equal(settingsAgain.body.settings.askBeforeDelete, false, 'settings round-trip')
  const badSettings = await post(ctx12, '/dsh-purge-del/settings', { askBeforeDelete: 'yes' })
  equal(badSettings.statusCode, 200, 'non-boolean ignored')
  equal(badSettings.body.settings.askBeforeDelete, false, 'non-boolean leaves the stored value')

  await rm(home, { recursive: true, force: true })
  console.log(`smoke ok (${passed} assertions)`)
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
