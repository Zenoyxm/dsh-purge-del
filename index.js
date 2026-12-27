/**
 * Host half of dsh-purge-del.
 *
 * DSH 0.3.x has no "delete session": the row menu only archives (the log, the
 * projection cache and the workspace accounting all stay on disk), and the
 * workspace "delete" only removes the registration. This plugin adds the
 * missing capability as authenticated web routes that
 *
 *  1. refuse sessions with running work (a turn, job, schedule wake or live
 *     subagent would rewrite the log a moment after deletion),
 *  2. unload the session from the host store and wait for its persistence
 *     write lease, so the sidebar row disappears and no writer can resurrect
 *     the files,
 *  3. retire the session directory and its projection cache — to the system
 *     trash by default (staged first, trashed in the background), or outright
 *     when the caller asks for a permanent delete,
 *  4. drop every accounting trace: the workspace ledger, the private header
 *     and path indexes, the global archive set and the pin set,
 *  5. take checked subagent sessions with it, each through the same guards.
 *
 * Routes (all POST, all authenticated through the /api request guard):
 *   /dsh-purge-del/inspect     → one session's delete preview (children,
 *                                schedule references, accounting state)
 *   /dsh-purge-del/delete      → one session (+ checked children)
 *   /dsh-purge-del/client-log  → diagnostic lines from the browser half
 */
import { appendFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { writeFile } from 'node:fs/promises'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { spawn } from 'node:child_process'

/** Cordis plugin name. */
export const name = 'dsh-purge-del'

/** Services this plugin requires; optional ones are read through ctx.get. */
export const inject = ['webServer', 'workspaceRegistry']

const INSPECT_PATH = '/dsh-purge-del/inspect'
const DELETE_PATH = '/dsh-purge-del/delete'
const CLIENT_LOG_PATH = '/dsh-purge-del/client-log'
const SCAN_PATH = '/dsh-purge-del/scan'
const DELETE_WORKSPACE_PATH = '/dsh-purge-del/delete-workspace'
const DELETE_BATCH_PATH = '/dsh-purge-del/delete-batch'
const TRASH_LIST_PATH = '/dsh-purge-del/trash/list'
const TRASH_RESTORE_PATH = '/dsh-purge-del/trash/restore'
const TRASH_EMPTY_PATH = '/dsh-purge-del/trash/empty'
const SETTINGS_PATH = '/dsh-purge-del/settings'

/**
 * Session ids in DSH are normally `session-<uuid>`, but named sessions exist
 * without that prefix. Accept the general DSH spelling and derive every path
 * from the id, never from a client-supplied path.
 */
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,152}$/
const MAX_BODY_BYTES = 64 * 1024
const MAX_CHILDREN = 64
const MAX_BATCH = 500
const MAX_LISTED = 500
const STAGING_PREFIX = 'purge-staging'
const CLIENT_LOG_MAX_BYTES = 256 * 1024

/** Lease probe backoff: the first probe of a live session is almost always busy. */
const BUSY_RETRY_ATTEMPTS = 12
const BUSY_RETRY_BASE_MS = 20
const BUSY_RETRY_MAX_MS = 200

/** Typed error carrying the HTTP status and a machine-readable code. */
class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** DSH data directory: `$DSH_HOME` when set, else `~/.dsh`. */
function dshHome() {
  const override = process.env.DSH_HOME
  return override !== undefined && override !== '' ? override : join(homedir(), '.dsh')
}

function sessionsRoot() {
  return join(dshHome(), 'sessions')
}

/** A session id travels in two spellings; clean both. */
function idVariants(sessionId) {
  const out = new Set([sessionId])
  if (sessionId.startsWith('session-')) out.add(sessionId.slice('session-'.length))
  else out.add(`session-${sessionId}`)
  return [...out]
}

function bareSessionId(sessionId) {
  return sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function busyBackoff(attempt) {
  const step = BUSY_RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1)
  return Math.min(step, BUSY_RETRY_MAX_MS)
}

/** @param {import('node:http').ServerResponse} res @param {number} status @param {unknown} body */
function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

/** Read a bounded JSON body. @param {import('node:http').IncomingMessage} req */
async function readJsonBody(req) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') throw new HttpError(400, 'content-type', 'content-type must be application/json')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new HttpError(400, 'body', 'body too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/**
 * Every session header the host knows about, or `[]`. `sessionQuery` merges
 * live and persisted sessions and carries `parentSession`/`origin`, so the
 * parent/child map never has to be decoded out of the zstd logs.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
async function listSessionHeaders(ctx) {
  try {
    const query = ctx.get('sessionQuery')
    if (query && typeof query.listSessions === 'function') {
      const records = await query.listSessions()
      const headers = records
        .map((record) => record && record.header)
        .filter((header) => header && typeof header.id === 'string')
      if (headers.length > 0) return headers
    }
  } catch {
    // fall through to the persistence service
  }
  try {
    const persistence = ctx.get('sessionPersistence')
    if (persistence && typeof persistence.list === 'function') {
      const snapshots = await persistence.list({})
      return snapshots
        .map((snapshot) => snapshot && snapshot.header)
        .filter((header) => header && typeof header.id === 'string')
    }
  } catch {
    // no service can list sessions on this host
  }
  return []
}

/**
 * Every descendant of one session, breadth first. Only `origin === 'subagent'`
 * links a child to its parent; a fork records where it branched from but is a
 * conversation of its own and must not be swept up.
 * @param {Array<Record<string, unknown>>} headers
 * @param {string} sessionId
 */
function collectDescendants(headers, sessionId) {
  const byParent = new Map()
  for (const header of headers) {
    if (typeof header.parentSession !== 'string') continue
    if (header.origin !== 'subagent') continue
    const key = bareSessionId(header.parentSession)
    const list = byParent.get(key)
    if (list === undefined) byParent.set(key, [header])
    else list.push(header)
  }
  const found = []
  const seen = new Set([bareSessionId(sessionId)])
  const queue = [bareSessionId(sessionId)]
  while (queue.length > 0) {
    const current = queue.shift()
    for (const child of byParent.get(current) ?? []) {
      const key = bareSessionId(child.id)
      if (seen.has(key)) continue
      seen.add(key)
      found.push(child)
      queue.push(key)
    }
  }
  return found
}

/** The child list the dialog shows: identity, nesting depth and working directory. */
function describeChildren(headers, sessionId) {
  const byBare = new Map(headers.map((entry) => [bareSessionId(entry.id), entry]))
  return collectDescendants(headers, sessionId).map((entry) => {
    let depth = 1
    let cursor = entry
    while (typeof cursor.parentSession === 'string') {
      const parent = byBare.get(bareSessionId(cursor.parentSession))
      if (parent === undefined || bareSessionId(parent.id) === bareSessionId(sessionId)) break
      depth += 1
      cursor = parent
    }
    return {
      id: entry.id,
      depth,
      cwd: typeof entry.cwd === 'string' ? entry.cwd : undefined,
    }
  })
}

/** The children the caller asked to delete, narrowed to real descendants. */
function selectChildDeletes(headers, sessionId, requested) {
  if (!Array.isArray(requested) || requested.length === 0) return []
  const descendants = new Map()
  for (const entry of collectDescendants(headers, sessionId)) {
    descendants.set(bareSessionId(entry.id), entry.id)
  }
  const picked = []
  for (const id of requested) {
    if (typeof id !== 'string' || id === '') continue
    const hit = descendants.get(bareSessionId(id))
    if (hit !== undefined && !picked.includes(hit)) picked.push(hit)
  }
  return picked.slice(0, MAX_CHILDREN)
}

/** Scan every workspace directory under $DSH_HOME/sessions for the session's directories. */
function findSessionDirs(sessionId) {
  const root = sessionsRoot()
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const variants = idVariants(sessionId)
  const found = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    for (const variant of variants) {
      const candidate = join(root, entry.name, variant)
      try {
        if (statSync(candidate).isDirectory() && !found.includes(candidate)) found.push(candidate)
      } catch {
        // keep scanning
      }
    }
  }
  return found
}

/** Projection cache files for one session, both id spellings. */
function findSessionCaches(sessionId) {
  const root = join(dshHome(), 'storages', 'session_projcache', 'sessions')
  const found = []
  for (const variant of idVariants(sessionId)) {
    const candidate = join(root, `${variant}.json`)
    try {
      if (statSync(candidate)) found.push(candidate)
    } catch {
      // keep scanning
    }
  }
  return found
}

/** Read one projection cache file for display metadata. */
async function readCacheMetadata(sessionId) {
  const file = findSessionCaches(sessionId)[0]
  if (file === undefined) return null
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    const rows = parsed?.record?.rows ?? {}
    const title = typeof rows.title?.val === 'string' ? rows.title.val : null
    const list = rows.sessionListMetadata?.val ?? {}
    const cwd = typeof parsed?.record?.identity?.cwd === 'string' ? parsed.record.identity.cwd : null
    return {
      title,
      cwd,
      blank: list.blank === true,
      at: typeof list.lastPromptAt === 'number' ? list.lastPromptAt : null,
    }
  } catch {
    return null
  }
}

/**
 * Scheduled tasks that reference the session. Read-only: the delete preview
 * warns about them; cleaning ended references up is a later milestone.
 */
async function readScheduleRefs(sessionId) {
  const file = join(dshHome(), 'storages', 'schedule.json')
  let parsed
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return []
  }
  const tasks = parsed?.tables?.tasks
  if (tasks === null || typeof tasks !== 'object') return []
  const bare = bareSessionId(sessionId)
  const refs = []
  for (const [id, task] of Object.entries(tasks)) {
    if (task === null || typeof task !== 'object') continue
    const involved = Array.isArray(task.involvedSessionIds)
      && task.involvedSessionIds.some((entry) => typeof entry === 'string' && bareSessionId(entry) === bare)
    const targeted = task.target !== null && typeof task.target === 'object'
      && typeof task.target.sessionId === 'string' && bareSessionId(task.target.sessionId) === bare
    if (!involved && !targeted) continue
    const record = task.record !== null && typeof task.record === 'object' ? task.record : {}
    refs.push({
      id,
      title: typeof record.title === 'string' ? record.title : null,
      status: typeof task.status === 'string' ? task.status : 'unknown',
      targetKind: typeof task.target?.kind === 'string' ? task.target.kind : null,
    })
  }
  return refs
}

/** The registry-global archive and pin sets, read-only, best effort. */
async function readGlobalSets(ctx) {
  try {
    const registry = ctx.get('workspaceRegistry')
    if (registry && Array.isArray(registry.archivedSessionIds)) {
      return { archived: new Set(registry.archivedSessionIds), pinned: new Set(registry.pinnedSessionIds ?? []) }
    }
  } catch {
    // fall through to the durable file
  }
  try {
    const parsed = JSON.parse(await readFile(join(dshHome(), 'storages', 'workspace.json'), 'utf8'))
    const global = parsed?.global ?? {}
    return {
      archived: new Set(Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds : []),
      pinned: new Set(Array.isArray(global.pinnedSessionIds) ? global.pinnedSessionIds : []),
    }
  } catch {
    return { archived: new Set(), pinned: new Set() }
  }
}

/**
 * The workspace's main directory across DSH releases: 0.4 keeps it in the
 * owned environment (workspace storage v3, `Workspace.path` removed), earlier
 * releases name it on `Workspace.path`. Returns null when neither exists.
 * @param {any} ctx
 * @param {any} workspace
 */
function workspaceDirectory(ctx, workspace) {
  if (workspace === null || typeof workspace !== 'object') return null
  const environmentId = typeof workspace.defaultEnvironmentId === 'string' ? workspace.defaultEnvironmentId : ''
  if (environmentId !== '') {
    const environments = ctx.get('workspaceRegistry')?.environments ?? null
    if (environments !== null && typeof environments.mainDirectory === 'function') {
      try {
        const directory = environments.mainDirectory(environmentId)
        if (typeof directory === 'string' && directory !== '') return directory
      } catch {
        // unknown environment id: fall through to the legacy path field
      }
    }
  }
  return typeof workspace.path === 'string' && workspace.path !== '' ? workspace.path : null
}

/**
 * Ask the composed providers what still runs for a session. The same
 * waterfall archive-while-idle consults: residency is not activity — leaving
 * a conversation keeps it loaded, but only real work owes writes to disk.
 * @returns {Promise<Array<{kind?: string}>>}
 */
async function sessionActivity(ctx, sessionId) {
  try {
    return await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
  } catch {
    return []
  }
}

function activityKinds(activity) {
  return [...new Set(activity.map((entry) => entry?.kind).filter(Boolean))].join('、')
}

/** Cancel a running agent and wait (briefly) for it to settle. */
async function quiesceAgent(ctx, sessionId) {
  const agents = ctx.get('agents')
  if (!agents || typeof agents.get !== 'function') return false
  const agent = agents.get(sessionId)
  if (!agent) return false
  try {
    if (typeof agent.cancel === 'function') agent.cancel({ kind: 'user' })
  } catch {
    // agent may already be settling
  }
  if (typeof agent.whenIdle === 'function') {
    try {
      await Promise.race([agent.whenIdle(), sleep(10000)])
    } catch {
      // proceed with deletion anyway
    }
  }
  return true
}

/**
 * Flush a live session, then detach its entered record so DSH emits
 * host/session-removed and the client list drops the row. The persistence
 * retirement started by session/disposed is awaited before the caller unlinks
 * anything, because its final drain could otherwise recreate the directory.
 */
async function flushAndDetach(ctx, sessionId) {
  const sessions = ctx.get('sessions')
  let flushed = false
  let detached = false
  let captured = null
  if (sessions) {
    for (const variant of idVariants(sessionId)) {
      const live = typeof sessions.get === 'function' ? sessions.get(variant) : undefined
      if (!live) continue
      if (captured === null) captured = live
      if (typeof sessions.flush === 'function') {
        try {
          // A stuck agent drain must not pin the whole delete request: the
          // log is removed anyway, so flush is best effort with a deadline.
          await Promise.race([Promise.resolve(sessions.flush(live)).catch(() => {}), sleep(10000)])
          flushed = true
        } catch {
          // the log is removed anyway
        }
      }
      try {
        const entered = sessions.store && typeof sessions.store.get === 'function' ? sessions.store.get(variant) : undefined
        if (entered && typeof entered.detach === 'function') {
          entered.detach()
          detached = true
        }
      } catch {
        // best effort: the directory removal below is the authority
      }
    }
  }
  const sp = ctx.get('sessionPersistence')
  try {
    const retirement = sp && sp.retirements && typeof sp.retirements.get === 'function' ? sp.retirements.get(sessionId) : undefined
    if (retirement && typeof retirement.then === 'function') await retirement
  } catch {
    // no retirement registry: nothing to wait for
  }
  return { flushed, detached, session: captured }
}

/**
 * Re-emit the disposal edge once the files are gone. The session list
 * projection recomputes on `session/disposed`; the store emits it at detach
 * time, i.e. BEFORE the log is retired, so without a second edge the sidebar
 * keeps a ghost row for a session whose log no longer exists. Cordis
 * aggregates listener failures, so a synthetic { id } never breaks the emit.
 * @param {any} ctx
 * @param {string | { id?: string }} sessionOrId
 */
function reannounce(ctx, sessionOrId) {
  const session = typeof sessionOrId === 'string' ? { id: sessionOrId } : sessionOrId
  if (session === null || typeof session !== 'object' || typeof session.id !== 'string' || session.id === '') return
  try {
    if (typeof ctx.emit === 'function') ctx.emit('session/disposed', session)
  } catch {
    // listener failures aggregate inside cordis; the edge is best effort
  }
}

/**
 * The mirror edge of reannounce for restores: the session list projection
 * recomputes on `session/created`, and neither registry attach nor the
 * reenter self-heal emits it, so without this a restored session stays
 * invisible in the sidebar until the client restarts.
 * @param {any} ctx
 * @param {string} id
 */
function reviveEdge(ctx, id) {
  let session = null
  try {
    const sessions = ctx.get('sessions')
    if (sessions && typeof sessions.get === 'function') session = sessions.get(id) ?? null
  } catch {
    session = null
  }
  const target = session !== null && typeof session === 'object' && typeof session.id === 'string' ? session : { id }
  try {
    if (typeof ctx.emit === 'function') ctx.emit('session/created', target)
  } catch {
    // listener failures aggregate inside cordis; the edge is best effort
  }
}

/**
 * Probe the persistence write lease. Holding it proves no active writer is
 * around; it is released immediately. Detaching a live session releases its
 * lease asynchronously, so the probe is retried with a short exponential
 * backoff before the request is refused.
 */
async function assertNoActiveWriter(ctx, sessionId) {
  const sp = ctx.get('sessionPersistence')
  if (!sp || typeof sp.open !== 'function') return false
  for (let attempt = 1; attempt <= BUSY_RETRY_ATTEMPTS; attempt += 1) {
    let handle = null
    let busy = false
    try {
      handle = await sp.open(sessionId, 'write')
    } catch (error) {
      const message = String((error && error.message) || error)
      if (/own|busy|lock|hold|writer/i.test(message)) busy = true
      else return false
    } finally {
      try {
        if (handle && typeof handle.close === 'function') await handle.close()
      } catch {
        // lease release failure is harmless: the directory is removed next
      }
    }
    if (!busy) return true
    if (attempt < BUSY_RETRY_ATTEMPTS) await sleep(busyBackoff(attempt))
  }
  throw new HttpError(409, 'busy', '会话正被 DSH 占用，稍后再试（或重启 DSH）。')
}

// The one shared mutation — workspace accounting — is serialized through a
// lock so two deletions can never interleave on the same store.
let workspaceLock = Promise.resolve()

function withWorkspaceLock(fn) {
  const run = workspaceLock.then(fn, fn)
  workspaceLock = run.then(() => undefined, () => undefined)
  return run
}

/**
 * Drop every accounting trace of one session: its workspace ledger slot, the
 * registry's private header/path indexes, and the global archive and pin
 * sets. All steps are idempotent; a missing trace is not a failure.
 */
async function detachFromWorkspace(ctx, sessionId) {
  const registry = ctx.get('workspaceRegistry')
  if (!registry) return false
  const variants = idVariants(sessionId)
  let touched = false
  try {
    if (typeof registry.list === 'function') {
      for (const entry of registry.list()) {
        if (!entry || !Array.isArray(entry.sessionIds)) continue
        if (!variants.some((variant) => entry.sessionIds.includes(variant))) continue
        try {
          await entry.detachSession(sessionId)
          touched = true
        } catch {
          // keep going: the global set cleanup below still applies
        }
      }
    }
  } catch {
    // registry unavailable
  }
  try {
    if (registry.sessionPaths && typeof registry.sessionPaths.delete === 'function') {
      for (const variant of variants) registry.sessionPaths.delete(variant)
    }
  } catch {
    // private map absent on this version
  }
  try {
    if (registry.headers && typeof registry.headers.delete === 'function') {
      for (const variant of variants) registry.headers.delete(variant)
    }
  } catch {
    // private map absent on this version
  }
  for (const method of ['unarchiveSession', 'unpinSession']) {
    try {
      if (typeof registry[method] === 'function') await registry[method](sessionId)
    } catch {
      // idempotent sets: a missing entry resolves without writing
    }
  }
  return touched
}

// --- in-app trash -----------------------------------------------------------
//
// Deletes no longer touch the OS recycle bin: removed artifacts are MOVED
// under $DSH_HOME/trash/<entry-id>/, and a ledger file remembers where every
// artifact came from. "Restore" reverses the moves and rewrites the ledgers;
// "delete permanently" / "empty" removes the trash directory. The ledger is
// its own storage file, guarded by a lock like the workspace registry's.

const TRASH_DIR_NAME = 'trash'
const TRASH_STORE_PATH = join('storages', 'purge-del-trash.json')

function trashRoot() {
  return join(dshHome(), TRASH_DIR_NAME)
}

function trashStorePath() {
  return join(dshHome(), TRASH_STORE_PATH)
}

let trashLock = Promise.resolve()

function withTrashLock(fn) {
  const run = trashLock.then(fn, fn)
  trashLock = run.then(() => undefined, () => undefined)
  return run
}

/** Read the trash ledger; a missing or corrupt file reads as empty. */
async function readTrash() {
  try {
    const parsed = JSON.parse(await readFile(trashStorePath(), 'utf8'))
    const entries = Array.isArray(parsed?.entries) ? parsed.entries : []
    return entries.filter((entry) => entry && typeof entry.id === 'string')
  } catch {
    return []
  }
}

/** Persist the trash ledger. Callers hold the trash lock. */
async function writeTrash(entries) {
  const dir = dirname(trashStorePath())
  await mkdir(dir, { recursive: true })
  await writeFile(trashStorePath(), `${JSON.stringify({ unit: { name: 'purge-del-trash', version: 1 }, entries }, null, 2)}\n`, 'utf8')
}

/** Approximate a path tree's size, capped so huge workspaces stay fast. */
async function pathSizeBytes(target, budget = 5000) {
  let seen = 0
  let total = 0
  const stack = [target]
  while (stack.length > 0 && seen < budget) {
    const current = stack.pop()
    seen += 1
    let stats = null
    try {
      stats = statSync(current)
    } catch {
      continue
    }
    if (stats.isFile()) total += stats.size
    else if (stats.isDirectory()) {
      let children = []
      try {
        children = readdirSync(current)
      } catch {
        continue
      }
      for (const child of children) stack.push(join(current, child))
    }
  }
  return total
}

/** A fresh trash entry record. */
function newTrashEntry(kind, meta) {
  return {
    id: `trash-${randomUUID()}`,
    kind,
    title: meta.title ?? null,
    deletedAt: new Date().toISOString(),
    sessionId: meta.sessionId ?? null,
    workspaceId: meta.workspaceId ?? null,
    workspacePath: meta.workspacePath ?? null,
    workspaceTitle: meta.workspaceTitle ?? null,
    sessionIds: meta.sessionIds ?? [],
    archived: meta.archived ?? false,
    pinned: meta.pinned ?? false,
    archivedMembers: meta.archivedMembers ?? [],
    pinnedMembers: meta.pinnedMembers ?? [],
    moved: [],
    children: [],
    sizeBytes: 0,
  }
}

/**
 * Move paths into one trash entry directory, recording every move so a later
 * restore puts each artifact back exactly where it came from.
 */
async function moveToTrash(entryId, paths) {
  const dir = join(trashRoot(), entryId)
  await mkdir(dir, { recursive: true })
  const moved = []
  for (const path of paths) {
    if (!existsSync(path)) continue
    let destination = join(dir, basename(path))
    if (existsSync(destination)) destination = join(dir, `${basename(path)}-${moved.length}`)
    try {
      await rename(path, destination)
      moved.push({ from: path, to: destination })
    } catch {
      // keep going: one stubborn path must not strand the rest
    }
  }
  pruneEmptyGroupDirs(moved.map((move) => move.from))
  return moved
}

/**
 * Drop session group directories left empty after their members moved away:
 * the group layer (`$DSH_HOME/sessions/<escaped-cwd>/`) has no ledger of its
 * own, so an empty shell is pure clutter. Only exactly-empty directories go.
 * @param {string[]} paths paths that were just moved out
 */
function pruneEmptyGroupDirs(paths) {
  const root = sessionsRoot()
  const groups = new Set()
  for (const path of paths) {
    const parent = dirname(path)
    if (parent !== root && dirname(parent) === root) groups.add(parent)
  }
  for (const group of groups) {
    try {
      if (readdirSync(group).length === 0) rmSync(group, { recursive: true, force: true })
    } catch {
      // best effort: an empty directory is clutter, not an error
    }
  }
}

/**
 * Take one session's files off the disk into a trash entry: its directories
 * and its cache rows, then any directory the teardown drain recreated.
 * The resweep only matters when something was unloaded; a never-resident
 * session (the common ghost) skips the wait, which keeps large batches fast.
 */
async function retireSessionFilesInto(sessionId, entryId, quiesced) {
  const caches = findSessionCaches(sessionId)
  const dirs = findSessionDirs(sessionId)
  const first = await moveToTrash(entryId, [...dirs, ...caches])
  let second = []
  if (quiesced) {
    await sleep(150)
    const again = findSessionDirs(sessionId).filter((dir) => !dirs.includes(dir))
    if (again.length > 0) second = await moveToTrash(entryId, again)
  }
  return { moved: [...first, ...second], caches: caches.length }
}

/** List the trash ledger for the UI. */
async function trashList() {
  const entries = await readTrash()
  return {
    generatedAt: new Date().toISOString(),
    total: entries.length,
    entries: entries.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      title: entry.title,
      deletedAt: entry.deletedAt,
      sessionCount: entry.kind === 'workspace' ? (entry.sessionIds ?? []).length : 1,
      sizeBytes: entry.sizeBytes,
      workspacePath: entry.workspacePath,
    })),
  }
}

/**
 * A restored session can still be held in memory as the detached agent from
 * before the delete: its Session object was detached from the SessionStore,
 * so appending to it throws "cannot append outside a SessionStore". When the
 * agent survived, re-entering its Session into the store revives it; every
 * guard makes this a no-op when the host already rebuilt the session.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} sessionId
 * @returns {Promise<boolean>} whether the session is live after the call
 */
async function reenterRestoredSession(ctx, sessionId) {
  const sessions = ctx.get('sessions')
  const agents = ctx.get('agents')
  if (!sessions || typeof sessions.get !== 'function' || typeof sessions.enter !== 'function') return false
  if (sessions.get(sessionId)) return true
  const agent = agents !== null && typeof agents === 'object' && typeof agents.get === 'function'
    ? agents.get(sessionId)
    : undefined
  const session = agent?.session
  if (session === undefined || session === null) return false
  try {
    sessions.enter(session)
    if (typeof sessions.announce === 'function') await sessions.announce(session)
    return true
  } catch {
    return false
  }
}

/**
 * Put one trashed entry back: every recorded move is reversed, the session
 * ledgers gain their rows again, and archived/pinned states are restored.
 * Workspace membership order is rebuilt by attaching members in reverse,
 * because attachSession prepends.
 */
async function restoreTrashEntry(ctx, entry) {
  const registry = ctx.get('workspaceRegistry')
  const notes = []
  const reentered = []
  const putBack = async (moves) => {
    for (const move of moves ?? []) {
      try {
        await mkdir(dirname(move.from), { recursive: true })
        await rename(move.to, move.from)
      } catch (error) {
        notes.push(`${basename(move.to)}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  await putBack(entry.moved)
  for (const child of entry.children ?? []) await putBack(child.moved)
  // Files are back: revive any in-memory agent that survived the delete, so
  // the next prompt appends to a live Session instead of a detached one.
  const repair = async (id) => {
    if (typeof id !== 'string' || id === '') return
    if (await reenterRestoredSession(ctx, id)) reentered.push(id)
  }
  for (const child of entry.children ?? []) await repair(child.id)
  if (entry.kind === 'workspace') {
    for (const id of entry.sessionIds ?? []) await repair(id)
  } else {
    await repair(entry.sessionId)
  }
  if (entry.kind === 'workspace') {
    if (typeof registry?.create !== 'function' || typeof entry.workspacePath !== 'string' || entry.workspacePath === '') {
      notes.push('workspace record not restored (registry unavailable)')
    } else {
      try {
        const entity = await registry.create(entry.workspacePath, entry.workspaceTitle ?? undefined)
        for (const id of [...(entry.sessionIds ?? [])].reverse()) {
          try {
            await entity.attachSession(id)
          } catch (error) {
            notes.push(`${id.slice(0, 16)}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        for (const id of entry.archivedMembers ?? []) {
          try {
            await registry.archiveSession(id)
          } catch { /* best effort */ }
        }
        for (const id of entry.pinnedMembers ?? []) {
          try {
            await registry.pinSession(id)
          } catch { /* best effort */ }
        }
      } catch (error) {
        notes.push(`create: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    for (const id of entry.sessionIds ?? []) reviveEdge(ctx, id)
    for (const child of entry.children ?? []) {
      if (typeof child.id === 'string') reviveEdge(ctx, child.id)
    }
    return { notes, reentered }
  }
  // Session entry: re-attach to its old workspace when that workspace still
  // exists; otherwise the session resurfaces under "ungrouped", which is
  // exactly what its header says.
  let entity
  if (typeof entry.workspaceId === 'string' && entry.workspaceId !== '') {
    try {
      entity = registry?.get?.(entry.workspaceId)
    } catch {
      entity = undefined
    }
  }
  const attach = async (id) => {
    if (entity && typeof entity.attachSession === 'function') {
      try {
        await entity.attachSession(id)
        return
      } catch { /* fall through to ungrouped */ }
    }
  }
  if (typeof entry.sessionId === 'string') await attach(entry.sessionId)
  for (const child of entry.children ?? []) {
    if (typeof child.id === 'string') await attach(child.id)
  }
  if (entry.archived && typeof registry?.archiveSession === 'function') {
    try {
      await registry.archiveSession(entry.sessionId)
    } catch { /* best effort */ }
  }
  if (entry.pinned && typeof registry?.pinSession === 'function') {
    try {
      await registry.pinSession(entry.sessionId)
    } catch { /* best effort */ }
  }
  if (typeof entry.sessionId === 'string') reviveEdge(ctx, entry.sessionId)
  for (const child of entry.children ?? []) {
    if (typeof child.id === 'string') reviveEdge(ctx, child.id)
  }
  return { notes, reentered }
}

/** Restore one or more trash entries; one result per id. */
async function restoreTrashEntries(ctx, ids) {
  const results = []
  for (const id of ids) {
    const entry = (await readTrash()).find((candidate) => candidate.id === id)
    if (entry === undefined) {
      results.push({ id, ok: false, error: 'not in trash' })
      continue
    }
    try {
      const outcome = await restoreTrashEntry(ctx, entry)
      await withTrashLock(async () => {
        await writeTrash((await readTrash()).filter((candidate) => candidate.id !== id))
        await rm(join(trashRoot(), id), { recursive: true, force: true }).catch(() => {})
      })
      results.push({ id, ok: true, notes: outcome.notes, reentered: outcome.reentered })
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  void appendHostLog(JSON.stringify({
    t: new Date().toISOString(),
    event: 'trash-restore',
    ids,
    reentered: results.flatMap((row) => row.reentered ?? []),
    failed: results.filter((row) => !row.ok).length,
  })).catch(() => {})
  return { results }
}

/** Permanently remove trash entries (selected ids, or everything). */
async function purgeTrashEntries(ctx, ids, all) {
  const removed = await withTrashLock(async () => {
    const entries = await readTrash()
    const keep = []
    const gone = []
    const goneSessionIds = []
    for (const entry of entries) {
      if (all === true || ids.includes(entry.id)) {
        await rm(join(trashRoot(), entry.id), { recursive: true, force: true }).catch(() => {})
        gone.push(entry.id)
        if (entry.kind === 'session' && typeof entry.sessionId === 'string') goneSessionIds.push(entry.sessionId)
      } else {
        keep.push(entry)
      }
    }
    if (keep.length === 0) await rm(trashRoot(), { recursive: true, force: true }).catch(() => {})
    await writeTrash(keep)
    return { gone, goneSessionIds }
  })
  for (const sessionId of removed.goneSessionIds) reannounce(ctx, sessionId)
  void appendHostLog(JSON.stringify({
    t: new Date().toISOString(),
    event: 'trash-purge',
    all: all === true,
    removed: removed.gone.length,
  })).catch(() => {})
  return { removed: removed.gone.length }
}

// --- plugin settings ---------------------------------------------------------
//
// Two client-behavior switches, kept in their own storage file so the client
// can read them without the host row config (which client bundles cannot see).

const SETTINGS_DEFAULTS = { askBeforeDelete: true, cascadeChildren: false }

function settingsFilePath() {
  return join(dshHome(), 'storages', 'purge-del-settings.json')
}

async function readSettings() {
  try {
    const parsed = JSON.parse(await readFile(settingsFilePath(), 'utf8'))
    const source = parsed !== null && typeof parsed === 'object' ? parsed : {}
    return {
      askBeforeDelete: typeof source.askBeforeDelete === 'boolean' ? source.askBeforeDelete : SETTINGS_DEFAULTS.askBeforeDelete,
      cascadeChildren: typeof source.cascadeChildren === 'boolean' ? source.cascadeChildren : SETTINGS_DEFAULTS.cascadeChildren,
    }
  } catch {
    return { ...SETTINGS_DEFAULTS }
  }
}

async function writeSettings(next) {
  const dir = dirname(settingsFilePath())
  await mkdir(dir, { recursive: true })
  await writeFile(settingsFilePath(), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  void appendHostLog(JSON.stringify({
    t: new Date().toISOString(),
    event: 'settings',
    settings: next,
  })).catch(() => {})
}

// --- core delete ------------------------------------------------------------

/**
 * Phase 1 — stop everything that writes to a session and flush its log.
 */
async function stopSession(ctx, sessionId) {
  await quiesceAgent(ctx, sessionId)
  return flushAndDetach(ctx, sessionId)
}

/** Phase 2 — wait for the write lease. */
async function requireWritable(ctx, sessionId) {
  await assertNoActiveWriter(ctx, sessionId)
}

/**
 * Delete one session end to end: activity gate, stop, lease, retire files,
 * verify, drop accounting, then the checked children (each through the same
 * guards; an active child is reported skipped, never silently left).
 * Removed artifacts land in one in-app trash entry, which remembers every
 * move so the cleanup UI can restore or empty it later.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} sessionId
 * @param {{childSessionIds?: string[]}} [options]
 */
async function purgeSession(ctx, sessionId, options) {
  if (!SESSION_ID_RE.test(sessionId)) throw new HttpError(400, 'invalid', 'invalid session id')
  const startedAt = Date.now()
  void appendHostLog(JSON.stringify({
    t: new Date().toISOString(),
    event: 'purge-start',
    sessionId,
  })).catch(() => {})
  /** @param {string} name */
  const phase = (name) => {
    void appendHostLog(JSON.stringify({
      t: new Date().toISOString(),
      event: 'purge-phase',
      sessionId,
      phase: name,
      ms: Date.now() - startedAt,
    })).catch(() => {})
  }

  const activity = await sessionActivity(ctx, sessionId)
  if (activity.length > 0) {
    const kinds = activityKinds(activity)
    throw new HttpError(409, 'active', kinds
      ? `这个会话正在运行（${kinds}），等它停下来再删除。`
      : '这个会话正在运行，等它停下来再删除。')
  }

  const headers = await listSessionHeaders(ctx)
  const childIds = selectChildDeletes(headers, sessionId, options?.childSessionIds)

  // Ledger context for the trash entry: owning workspace, title, archive and
  // pin state — all read before anything moves, so a restore can put the
  // session back exactly where it lived.
  const meta = await readCacheMetadata(sessionId)
  const globalSets = await readGlobalSets(ctx)
  const variants = idVariants(sessionId)
  let owner
  try {
    owner = (ctx.workspaceRegistry?.list?.() ?? []).find((workspace) => (workspace.sessionIds ?? []).some((id) => variants.includes(id)))
  } catch {
    owner = undefined
  }
  const entry = newTrashEntry('session', {
    title: meta?.title ?? null,
    sessionId,
    workspaceId: owner?.id ?? null,
    workspacePath: workspaceDirectory(ctx, owner),
    workspaceTitle: owner?.title ?? null,
    archived: globalSets.archived.has(sessionId) || variants.some((variant) => globalSets.archived.has(variant)),
    pinned: globalSets.pinned.has(sessionId) || variants.some((variant) => globalSets.pinned.has(variant)),
  })

  const stopResult = await stopSession(ctx, sessionId)
  phase('stopped')
  await requireWritable(ctx, sessionId)
  phase('writable')

  const files = await retireSessionFilesInto(sessionId, entry.id, stopResult.flushed || stopResult.detached)
  entry.moved.push(...files.moved)
  phase('retired')

  // Verify before touching the accounting: the deletion must be real.
  const sp = ctx.get('sessionPersistence')
  if (sp && typeof sp.stat === 'function') {
    const after = await sp.stat(sessionId).catch(() => undefined)
    if (after) throw new HttpError(500, 'verify', '删除后持久化服务仍能看到该会话。')
  }
  const leftoverDirs = findSessionDirs(sessionId)
  if (leftoverDirs.length > 0) throw new HttpError(500, 'verify', '会话目录未能完全移除。')
  phase('verified')

  const workspaceDetached = await withWorkspaceLock(() => detachFromWorkspace(ctx, sessionId))
  phase('ledger')
  if (files.moved.length === 0 && !workspaceDetached && !stopResult.flushed && !stopResult.detached) {
    throw new HttpError(404, 'not-found', '这条会话已经不存在了。')
  }

  const children = []
  for (const childId of childIds) {
    try {
      const childActivity = await sessionActivity(ctx, childId)
      if (childActivity.length > 0) {
        children.push({ id: childId, skipped: 'active', moved: 0 })
        continue
      }
      await quiesceAgent(ctx, childId)
      const childStop = await flushAndDetach(ctx, childId)
      await assertNoActiveWriter(ctx, childId)
      const childFiles = await retireSessionFilesInto(childId, entry.id, childStop.flushed || childStop.detached)
      await withWorkspaceLock(() => detachFromWorkspace(ctx, childId))
      entry.children.push({ id: childId, moved: childFiles.moved })
      children.push({ id: childId, moved: childFiles.moved.length })
    } catch (error) {
      children.push({
        id: childId,
        moved: 0,
        skipped: error instanceof HttpError && error.code === 'busy' ? 'busy' : 'error',
        error: String((error && error.message) || error),
      })
    }
  }

  entry.sizeBytes = await pathSizeBytes(join(trashRoot(), entry.id))
  const schedulePaused = await pauseScheduleTargets(ctx, sessionId)
  phase('schedule')
  for (const child of children) {
    if (child.skipped !== undefined) continue
    for (const paused of await pauseScheduleTargets(ctx, child.id)) {
      if (!schedulePaused.includes(paused)) schedulePaused.push(paused)
    }
  }
  await withTrashLock(async () => {
    await writeTrash([...(await readTrash()), entry])
  })
  phase('written')
  reannounce(ctx, (stopResult.session && typeof stopResult.session.id === 'string' ? stopResult.session : sessionId))
  void appendHostLog(JSON.stringify({
    t: new Date().toISOString(),
    event: 'trash-entry',
    kind: 'session',
    id: entry.id,
    sessionId,
    moved: files.moved.length,
    schedulePaused,
    ms: Date.now() - startedAt,
  })).catch(() => {})

  return {
    entryId: entry.id,
    moved: files.moved.length,
    workspaceDetached,
    flushed: stopResult.flushed,
    detached: stopResult.detached,
    children,
    schedulePaused,
  }
}

/**
 * Build the delete preview for one session: accounting state, title, child
 * sessions with their activity, and schedule references.
 */
async function inspectSession(ctx, sessionId) {
  if (!SESSION_ID_RE.test(sessionId)) throw new HttpError(400, 'invalid', 'invalid session id')
  const variants = idVariants(sessionId)
  const headers = await listSessionHeaders(ctx)
  const header = headers.find((entry) => variants.includes(entry.id) || bareSessionId(entry.id) === bareSessionId(sessionId))
  const store = ctx.get('sessions')?.store
  const live = store instanceof Map && [...store.keys()].some((key) => variants.includes(key) || bareSessionId(key) === bareSessionId(sessionId))
  const dirs = findSessionDirs(sessionId)
  const caches = findSessionCaches(sessionId)
  const meta = await readCacheMetadata(sessionId)
  const activity = await sessionActivity(ctx, sessionId)
  const globalSets = await readGlobalSets(ctx)
  let workspaces = []
  try {
    workspaces = ctx.workspaceRegistry?.list?.() ?? []
  } catch {
    workspaces = []
  }
  const owner = workspaces.find((workspace) => (workspace.sessionIds ?? []).some((id) => variants.includes(id)))
  const children = []
  for (const child of describeChildren(headers, sessionId)) {
    const childActivity = await sessionActivity(ctx, child.id)
    children.push({ ...child, active: childActivity.length > 0 })
  }
  const scheduleRefs = await readScheduleRefs(sessionId)
  return {
    id: sessionId,
    exists: header !== undefined || live || dirs.length > 0,
    live,
    diskPresent: dirs.length > 0,
    cachePresent: caches.length > 0,
    title: meta?.title ?? null,
    cwd: meta?.cwd ?? (typeof header?.cwd === 'string' ? header.cwd : null),
    blank: meta?.blank ?? false,
    at: meta?.at ?? null,
    workspace: owner === undefined ? null : (owner.title ?? workspaceDirectory(ctx, owner) ?? null),
    archived: globalSets.archived.has(sessionId) || variants.some((variant) => globalSets.archived.has(variant)),
    pinned: globalSets.pinned.has(sessionId) || variants.some((variant) => globalSets.pinned.has(variant)),
    active: activity.length > 0,
    activityKinds: activityKinds(activity) || null,
    children,
    scheduleRefs,
  }
}

// --- diagnostic log ----------------------------------------------------------

// --- workspace deep delete and batch -----------------------------------------

/** Every session directory id on disk, keyed by its bare uuid. */
function diskSessionIndex() {
  const root = sessionsRoot()
  const index = new Map()
  let groups
  try {
    groups = readdirSync(root, { withFileTypes: true })
  } catch {
    return index
  }
  for (const group of groups) {
    if (!group.isDirectory()) continue
    let entries
    try {
      entries = readdirSync(join(root, group.name), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory() && SESSION_ID_RE.test(entry.name)) index.set(bareSessionId(entry.name), entry.name)
    }
  }
  return index
}

/** Every projection-cache id on disk, keyed by its bare uuid. */
function cacheSessionIndex() {
  const root = join(dshHome(), 'storages', 'session_projcache', 'sessions')
  const index = new Map()
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return index
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const id = entry.name.slice(0, -'.json'.length)
    if (SESSION_ID_RE.test(id)) index.set(bareSessionId(id), id)
  }
  return index
}

/**
 * Read-only storage survey for the cleanup center. Three disjoint buckets of
 * leftovers, plus the workspace ledger:
 *  - ungrouped: known sessions no workspace accounts and nothing archived;
 *  - ghosts: artifacts on disk with no header anywhere (pure orphans);
 *  - staleCaches: a projection cache whose session directory is gone.
 * Nothing here mutates; the cleanup center only deletes what this reports.
 */
async function scanStorage(ctx) {
  const headers = await listSessionHeaders(ctx)
  const headerByBare = new Map(headers.map((header) => [bareSessionId(header.id), header]))
  const disk = diskSessionIndex()
  const caches = cacheSessionIndex()
  const globalSets = await readGlobalSets(ctx)
  let workspaces = []
  try {
    workspaces = ctx.workspaceRegistry?.list?.() ?? []
  } catch {
    workspaces = []
  }
  const accounted = new Set()
  for (const workspace of workspaces) {
    for (const id of workspace.sessionIds ?? []) accounted.add(bareSessionId(id))
  }
  const store = ctx.get('sessions')?.store
  const live = store instanceof Map ? new Set([...store.keys()].map((key) => bareSessionId(key))) : new Set()
  const ungrouped = []
  for (const [bare, header] of headerByBare) {
    if (accounted.has(bare)) continue
    if (globalSets.archived.has(header.id) || globalSets.archived.has(bare)) continue
    const meta = await readCacheMetadata(header.id)
    ungrouped.push({
      id: header.id,
      title: meta?.title ?? null,
      cwd: meta?.cwd ?? (typeof header.cwd === 'string' ? header.cwd : null),
      at: meta?.at ?? null,
      live: live.has(bare),
      diskPresent: disk.has(bare),
    })
  }
  ungrouped.sort((left, right) => (right.at ?? 0) - (left.at ?? 0) || left.id.localeCompare(right.id))
  const ghosts = []
  for (const [bare, diskId] of disk) {
    if (headerByBare.has(bare)) continue
    ghosts.push({ id: diskId, kind: caches.has(bare) ? 'disk+cache' : 'disk', title: null, cwd: null, at: null })
  }
  const staleCaches = []
  for (const [bare, cacheId] of caches) {
    if (disk.has(bare)) continue
    if (headerByBare.has(bare)) {
      const meta = await readCacheMetadata(cacheId)
      staleCaches.push({ id: cacheId, title: meta?.title ?? null })
    } else {
      ghosts.push({ id: cacheId, kind: 'cache', title: null, cwd: null, at: null })
    }
  }
  ghosts.sort((left, right) => left.id.localeCompare(right.id))
  const workspaceRows = workspaces.map((workspace) => {
    const directory = workspaceDirectory(ctx, workspace)
    return {
      id: workspace.id,
      title: workspace.title ?? null,
      path: directory,
      dirExists: directory !== null && existsSync(directory),
      sessionCount: (workspace.sessionIds ?? []).length,
    }
  })
  return {
    generatedAt: new Date().toISOString(),
    ungrouped: ungrouped.slice(0, MAX_LISTED),
    ghosts: ghosts.slice(0, MAX_LISTED),
    staleCaches: staleCaches.slice(0, MAX_LISTED),
    workspaces: workspaceRows,
    totals: {
      ungrouped: ungrouped.length,
      ghosts: ghosts.length,
      staleCaches: staleCaches.length,
      workspaces: workspaceRows.length,
    },
  }
}

/**
 * Pause schedule tasks whose delivery target is a deleted session: a
 * recurring task aimed at a gone session would keep waking nothing. The
 * service's edit API is a closed union (update|delete); pausing is the
 * reversible cleanup — the task stays visible for retargeting or deletion.
 * Tasks that merely list the id in involvedSessionIds keep it: that list is
 * informational and the patch API cannot rewrite it.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} sessionId
 * @returns {Promise<string[]>} paused task ids
 */
async function pauseScheduleTargets(ctx, sessionId) {
  const schedule = ctx.get('schedule')
  if (!schedule || typeof schedule.list !== 'function' || typeof schedule.edit !== 'function') return []
  const variants = idVariants(sessionId)
  const paused = []
  try {
    let offset = 0
    let pages = 0
    for (;;) {
      pages += 1
      if (pages > 50) break
      const page = await schedule.list({ limit: 200, offset })
      const items = Array.isArray(page?.items) ? page.items : []
      for (const entry of items) {
        const target = entry?.target
        const targetId = target !== null && typeof target === 'object' && target.kind === 'session' && typeof target.sessionId === 'string'
          ? target.sessionId
          : null
        if (targetId === null) continue
        if (!variants.includes(targetId) && bareSessionId(targetId) !== bareSessionId(sessionId)) continue
        if (entry.status !== 'active') continue
        try {
          await schedule.edit({
            id: entry.id,
            action: 'update',
            patch: { active: false },
            expectedUpdatedAt: entry.updatedAt ?? null,
          })
          paused.push(entry.id)
        } catch {
          // best effort: a conflict or input error must not fail the delete
        }
      }
      const total = typeof page?.total === 'number' ? page.total : offset + items.length
      if (items.length === 0 || offset + items.length >= total) break
      offset += items.length
    }
  } catch {
    // diagnostics only
  }
  return paused
}

/**
 * Deep-delete one workspace: every member session — archived ones included —
 * goes through the same guards a single delete uses, the registration goes,
 * and the directory itself joins the same in-app trash entry unless the
 * caller keeps it. An active member refuses before anything is written.
 */
async function purgeWorkspace(ctx, workspaceId, options) {
  const registry = ctx.get('workspaceRegistry')
  const entity = registry && typeof registry.list === 'function'
    ? registry.list().find((entry) => entry && entry.id === workspaceId)
    : undefined
  if (entity === undefined) throw new HttpError(404, 'not-found', '工作区不存在。')
  const members = [...(entity.sessionIds ?? [])]
  const active = []
  for (const id of members) {
    const activity = await sessionActivity(ctx, id)
    if (activity.length > 0) active.push({ id, kinds: activityKinds(activity) })
  }
  if (active.length > 0) {
    throw new HttpError(409, 'active',
      `工作区里有 ${active.length} 个会话正在运行（${active.map((entry) => entry.id.slice(0, 16)).join('、')}），请先停止再删除。`)
  }
  const globalSets = await readGlobalSets(ctx)
  const entry = newTrashEntry('workspace', {
    title: entity.title ?? null,
    workspaceId: entity.id,
    workspacePath: workspaceDirectory(ctx, entity),
    workspaceTitle: entity.title ?? null,
    sessionIds: members,
    archivedMembers: members.filter((id) => globalSets.archived.has(id)),
    pinnedMembers: members.filter((id) => globalSets.pinned.has(id)),
  })
  const results = []
  for (const id of members) {
    try {
      const stop = await stopSession(ctx, id)
      await requireWritable(ctx, id)
      const files = await retireSessionFilesInto(id, entry.id, stop.flushed || stop.detached)
      entry.moved.push(...files.moved)
      await withWorkspaceLock(() => detachFromWorkspace(ctx, id))
      results.push({ id, ok: true, moved: files.moved.length })
      reannounce(ctx, (stop.session && typeof stop.session.id === 'string' ? stop.session : id))
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  const schedulePaused = []
  for (const id of members) {
    for (const paused of await pauseScheduleTargets(ctx, id)) {
      if (!schedulePaused.includes(paused)) schedulePaused.push(paused)
    }
  }
  let removedRegistration = false
  if (typeof registry?.delete === 'function') {
    try {
      removedRegistration = Boolean(await registry.delete(workspaceId))
    } catch {
      removedRegistration = false
    }
  }
  const keepDirectory = options !== undefined && options !== null && options.includeDirectory === false
  let directoryMoved = 0
  const directory = workspaceDirectory(ctx, entity)
  if (!keepDirectory && directory !== null && existsSync(directory)) {
    const directoryMoves = await moveToTrash(entry.id, [directory])
    entry.moved.push(...directoryMoves)
    directoryMoved = directoryMoves.length
  }
  entry.sizeBytes = await pathSizeBytes(join(trashRoot(), entry.id))
  await withTrashLock(async () => {
    await writeTrash([...(await readTrash()), entry])
  })
  void appendHostLog(JSON.stringify({
    t: new Date().toISOString(),
    event: 'trash-entry',
    kind: 'workspace',
    id: entry.id,
    workspaceId,
    members: members.length,
    directoryMoved,
  })).catch(() => {})
  return { entryId: entry.id, workspaceId, members: results, removedRegistration, directoryMoved, schedulePaused }
}

/**
 * Batch delete for the trash-era UI: one result per id, never a batch-wide
 * HTTP failure. Serial on purpose — the accounting lock and the lease probes
 * make parallelism a wash at these sizes, and ghosts skip the teardown wait.
 */
async function purgeBatch(ctx, sessionIds, options) {
  const results = []
  for (const sessionId of sessionIds) {
    if (!SESSION_ID_RE.test(sessionId)) {
      results.push({ id: sessionId, ok: false, code: 'invalid', error: 'invalid session id' })
      continue
    }
    try {
      const outcome = await purgeSession(ctx, sessionId, { childSessionIds: [] })
      results.push({ id: sessionId, ok: true, entryId: outcome.entryId, moved: outcome.moved })
    } catch (error) {
      results.push({
        id: sessionId,
        ok: false,
        code: error instanceof HttpError ? error.code : 'internal',
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const failed = results.filter((row) => !row.ok)
  return { ok: failed.length === 0, deleted: results.length - failed.length, results }
}

async function appendClientLog(line) {
  const dir = join(dshHome(), 'storages')
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'dsh-purge-del-client.log')
  const existing = await stat(file).catch(() => null)
  if (existing !== null && existing.size > CLIENT_LOG_MAX_BYTES) await rm(file, { force: true })
  await appendFile(file, `${line}\n`, 'utf8')
}

/** Append one host-side access-log line; diagnostics must never break a request. */
async function appendHostLog(line) {
  const dir = join(dshHome(), 'storages')
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'dsh-purge-del-host.log')
  const existing = await stat(file).catch(() => null)
  if (existing !== null && existing.size > CLIENT_LOG_MAX_BYTES) await rm(file, { force: true })
  await appendFile(file, `${line}\n`, 'utf8')
}

// --- route handlers ----------------------------------------------------------

/**
 * Wrap a JSON POST handler: method check, bounded body parse, JSON outcome or
 * typed error, plus one host access-log line. Authentication is NOT here:
 * DSH 0.3.x webServer routes default to `auth: required`, so the web server
 * layer answers 401/503 for uncredentialed calls before this handler runs (a
 * bare script call getting 401 is the fastest proof the route is alive), and
 * the admitted peer arrives as the handler's third argument — unused here
 * because the plugin has no per-peer policy.
 */
function route(ctx, path, handler) {
  return async (req, res) => {
    const started = Date.now()
    let status = 0
    if (req.method !== 'POST') {
      status = 405
      sendJson(res, status, { error: 'POST only' })
      void appendHostLog(accessLine(path, req.method, status, started)).catch(() => {})
      return
    }
    let body
    try {
      body = await readJsonBody(req)
    } catch (error) {
      status = error instanceof HttpError ? error.status : 400
      sendJson(res, status, {
        error: error instanceof Error ? error.message : String(error),
      })
      void appendHostLog(accessLine(path, req.method, status, started)).catch(() => {})
      return
    }
    try {
      const outcome = await handler(ctx, body)
      status = outcome.status ?? 200
      sendJson(res, status, outcome.body)
    } catch (error) {
      if (error instanceof HttpError) {
        status = error.status
        sendJson(res, status, { error: error.message, code: error.code })
      } else {
        status = 500
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) })
      }
    }
    void appendHostLog(accessLine(path, req.method, status, started)).catch(() => {})
  }
}

function accessLine(path, method, status, started) {
  return JSON.stringify({
    t: new Date().toISOString(),
    path,
    method,
    status,
    ms: Date.now() - started,
  })
}

/** Register the plugin's three authenticated JSON routes. */
export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: INSPECT_PATH,
    handler: route(ctx, INSPECT_PATH, async (_ctx, body) => {
      const sessionId = typeof body === 'object' && body !== null && typeof body.sessionId === 'string' ? body.sessionId : ''
      if (!SESSION_ID_RE.test(sessionId)) throw new HttpError(400, 'invalid', 'invalid session id')
      return { status: 200, body: await inspectSession(ctx, sessionId) }
    }),
  }), 'dsh-purge-del: inspect endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: DELETE_PATH,
    handler: route(ctx, DELETE_PATH, async (_ctx, body) => {
      const sessionId = typeof body === 'object' && body !== null && typeof body.sessionId === 'string' ? body.sessionId : ''
      if (!SESSION_ID_RE.test(sessionId)) throw new HttpError(400, 'invalid', 'invalid session id')
      const recycle = typeof body === 'object' && body !== null && body.recycle === false ? false : true
      const childSessionIds = typeof body === 'object' && body !== null && Array.isArray(body.childSessionIds) ? body.childSessionIds : []
      const result = await purgeSession(ctx, sessionId, { recycle, childSessionIds })
      return { status: 200, body: { ok: true, ...result } }
    }),
  }), 'dsh-purge-del: delete endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: CLIENT_LOG_PATH,
    handler: route(ctx, CLIENT_LOG_PATH, async (_ctx, body) => {
      const event = typeof body === 'object' && body !== null && typeof body.event === 'string' ? body.event.slice(0, 120) : ''
      if (event === '') throw new HttpError(400, 'invalid', 'event required')
      const detail = typeof body === 'object' && body !== null ? body.detail : null
      const entry = JSON.stringify({
        t: new Date().toISOString(),
        event,
        detail: typeof detail === 'string' ? detail.slice(0, 2000) : (detail ?? null),
      })
      try {
        await appendClientLog(entry)
      } catch {
        // diagnostics must never break the action being diagnosed
      }
      return { status: 200, body: { ok: true } }
    }),
  }), 'dsh-purge-del: client diagnostics endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SCAN_PATH,
    handler: route(ctx, SCAN_PATH, async () => ({ status: 200, body: await scanStorage(ctx) })),
  }), 'dsh-purge-del: storage survey endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: DELETE_WORKSPACE_PATH,
    handler: route(ctx, DELETE_WORKSPACE_PATH, async (_ctx, body) => {
      const workspaceId = typeof body === 'object' && body !== null && typeof body.workspaceId === 'string'
        ? body.workspaceId
        : ''
      if (workspaceId === '') throw new HttpError(400, 'invalid', 'invalid workspace id')
      const includeDirectory = typeof body === 'object' && body !== null && body.includeDirectory === false ? false : true
      const result = await purgeWorkspace(ctx, workspaceId, { includeDirectory })
      return { status: 200, body: { ok: true, ...result } }
    }),
  }), 'dsh-purge-del: workspace deep-delete endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: DELETE_BATCH_PATH,
    handler: route(ctx, DELETE_BATCH_PATH, async (_ctx, body) => {
      const raw = typeof body === 'object' && body !== null && Array.isArray(body.sessionIds) ? body.sessionIds : []
      const ids = [...new Set(raw.filter((value) => typeof value === 'string'))].slice(0, MAX_BATCH)
      if (ids.length === 0) throw new HttpError(400, 'invalid', 'invalid session ids')
      const result = await purgeBatch(ctx, ids)
      return { status: 200, body: result }
    }),
  }), 'dsh-purge-del: batch delete endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TRASH_LIST_PATH,
    handler: route(ctx, TRASH_LIST_PATH, async () => ({ status: 200, body: await trashList() })),
  }), 'dsh-purge-del: trash list endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TRASH_RESTORE_PATH,
    handler: route(ctx, TRASH_RESTORE_PATH, async (_ctx, body) => {
      const raw = typeof body === 'object' && body !== null && Array.isArray(body.ids) ? body.ids : []
      const ids = [...new Set(raw.filter((value) => typeof value === 'string'))]
      if (ids.length === 0) throw new HttpError(400, 'invalid', 'invalid trash ids')
      return { status: 200, body: await restoreTrashEntries(ctx, ids) }
    }),
  }), 'dsh-purge-del: trash restore endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TRASH_EMPTY_PATH,
    handler: route(ctx, TRASH_EMPTY_PATH, async (_ctx, body) => {
      const all = typeof body === 'object' && body !== null && body.all === true
      const raw = typeof body === 'object' && body !== null && Array.isArray(body.ids) ? body.ids : []
      const ids = [...new Set(raw.filter((value) => typeof value === 'string'))]
      if (!all && ids.length === 0) throw new HttpError(400, 'invalid', 'invalid trash ids')
      return { status: 200, body: await purgeTrashEntries(ctx, ids, all) }
    }),
  }), 'dsh-purge-del: trash empty endpoint')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SETTINGS_PATH,
    handler: route(ctx, SETTINGS_PATH, async (_ctx, body) => {
      const current = await readSettings()
      if (typeof body !== 'object' || body === null) return { status: 200, body: { settings: current } }
      const next = { ...current }
      let changed = false
      if (typeof body.askBeforeDelete === 'boolean' && body.askBeforeDelete !== next.askBeforeDelete) {
        next.askBeforeDelete = body.askBeforeDelete
        changed = true
      }
      if (typeof body.cascadeChildren === 'boolean' && body.cascadeChildren !== next.cascadeChildren) {
        next.cascadeChildren = body.cascadeChildren
        changed = true
      }
      if (changed) await writeSettings(next)
      return { status: 200, body: { settings: next } }
    }),
  }), 'dsh-purge-del: settings endpoint')
}
