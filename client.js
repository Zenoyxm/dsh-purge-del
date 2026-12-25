/**
 * Client half of dsh-purge-del.
 *
 * One surface in M1: a "删除会话…" entry in every session row menu, opening a
 * confirmation dialog that previews what will be removed (accounting state,
 * child sessions with checkboxes — all ticked by default — and scheduled
 * tasks referencing the session) and then posts the delete to the host.
 *
 * Plugins may not import Harness client packages, so everything is plain
 * React elements styled from `--dsw-alias-*` theme variables, following the
  * same rules as the shipped decoration templates. After a successful delete
  * the shell reloads: the sidebar list is a host-pushed snapshot, and a reload
  * is the only way to be certain the deleted rows are gone instead of
  * lingering under "未分组".
 */
window.__ModuleLoader__.load({
  id: 'dsh-purge-del',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const INSPECT_ENDPOINT = '/dsh-purge-del/inspect'
    const DELETE_ENDPOINT = '/dsh-purge-del/delete'
    const LOG_ENDPOINT = '/dsh-purge-del/client-log'
    const DELETE_WORKSPACE_ENDPOINT = '/dsh-purge-del/delete-workspace'
    const TRASH_LIST_ENDPOINT = '/dsh-purge-del/trash/list'
    const TRASH_RESTORE_ENDPOINT = '/dsh-purge-del/trash/restore'
    const TRASH_EMPTY_ENDPOINT = '/dsh-purge-del/trash/empty'
    const SETTINGS_ENDPOINT = '/dsh-purge-del/settings'
    const LOCALE_NS = 'dsh-purge-del'
    /** Runtime UI copy; locale/*.json carries only the plugin-manager metadata. */
    const STRINGS = {
    zh: {
      'err.checkHttp': '检查失败（HTTP {status}）',
      'err.check': '检查失败：{message}',
      'err.skipped': '（子会话：{list}）',
      'err.skippedActive': '运行中',
      'err.skippedFailed': '失败',
      'err.deleteHttp': '删除失败（HTTP {status}）',
      'err.delete': '删除失败：{message}',
      'err.loadHttp': '加载失败（HTTP {status}）',
      'err.load': '加载失败：{message}',
      'err.restoreFailed': '{n} 个失败：{errors}',
      'err.restored': '已恢复 {ok} 项{note}',
      'err.restore': '恢复失败：{message}',
      'err.purged': '已彻底删除 {n} 项',
      'err.emptied': '已清空 {n} 项',
      'err.emptyFail': '清空失败：{message}',
      'err.wsPartial': '已删除，{n} 个成员会话失败：{errors}',
      'err.timeout': '请求超时：host 可能在后台继续处理——稍后到回收站或诊断日志确认结果。',
      'trash.sizeUnknown': '大小未知',
      'trash.title': '回收站（{n}）',
      'trash.ariaLabel': '回收站',
      'trash.loading': '正在加载…',
      'trash.empty': '回收站是空的。用本插件删除的会话与工作区会出现在这里，可以恢复或彻底删除。',
      'trash.selectAll': '全选/取消',
      'trash.hint': '勾选后恢复或彻底删除；「全部清空」清掉所有项。',
      'trash.kindWorkspace': '工作区',
      'trash.kindSession': '会话',
      'trash.members': '{count} 个成员会话',
      'trash.oneSession': '1 个会话',
      'trash.deletedAt': '{at} 删除',
      'trash.close': '关闭',
      'trash.emptyAll': '全部清空',
      'trash.emptyAllConfirm': '确认全部清空',
      'trash.purge': '彻底删除',
      'trash.restore': '恢复',
      'trash.working': '处理中…',
      'ws.title': '彻底删除工作区',
      'ws.bodyWithCount': '连同 {count} 个成员会话（含已归档）一起删除；日志、缓存与工作区目录进应用内回收站（可恢复）。',
      'ws.bodyNoCount': '成员会话（含已归档）一起删除；日志、缓存与工作区目录进应用内回收站（可恢复）。',
      'ws.activeWarn': '任一成员会话正在运行时整体拒绝，请先停止再试。',
      'ok': '确定',
      'cancel': '取消',
      'deleting': '删除中…',
      'openTrash': '打开回收站…',
      'menu.delete': '删除会话（dsh-purge-del）',
      'menu.wsDeep': '彻底删除工作区（dsh-purge-del）',
      'purge.title': '删除会话',
      'purge.untitled': '（无标题会话）',
      'purge.checking': '正在检查…',
      'purge.gone': '这条会话在持久化记录里已不存在，将只清理残留的磁盘文件与记账。',
      'purge.active': '这个会话正在运行（{kinds}），请先停止再删除。',
      'purge.activeAny': '有工作在跑',
      'purge.workspace': '工作区：{name}',
      'purge.archived': '状态：已归档',
      'purge.body': '会话日志、投影缓存与工作区记账将被移除，文件进入应用内回收站（插件页 → 回收站 可恢复或彻底删除）。删除后页面会刷新。',
      'purge.children': '子代理会话（{n}）',
      'purge.childrenHint': '默认全部勾选；运行中的子会话会被跳过并报告。',
      'purge.childRunning': ' · 运行中',
      'purge.schedule': '有 {n} 个未结束的定时任务引用这个会话（{titles}），删除后它们将找不到目标会话。',
      'purge.delete': '删除',
      'settings.open': '设置…',
      'settings.title': '设置',
      'settings.ask': '删除时询问',
      'settings.askHint': '关 = 点菜单直接删；运行中的会话仍会拒绝。',
      'settings.cascade': '子会话不询问直接级联',
      'settings.cascadeHint': '开 = 子代理会话跟着父会话一起删，不再列出勾选。',
      'settings.save': '保存',
      'settingsNav': '彻底清理',
      'space.title': '彻底清理 (dsh-purge-del)',
      'space.desc': '会话与工作区的真删除、应用内回收站，以及删除行为开关。',
    },
    en: {
      'err.checkHttp': 'Check failed (HTTP {status})',
      'err.check': 'Check failed: {message}',
      'err.skipped': '(subagents: {list})',
      'err.skippedActive': 'running',
      'err.skippedFailed': 'failed',
      'err.deleteHttp': 'Delete failed (HTTP {status})',
      'err.delete': 'Delete failed: {message}',
      'err.loadHttp': 'Load failed (HTTP {status})',
      'err.load': 'Load failed: {message}',
      'err.restoreFailed': '{n} failed: {errors}',
      'err.restored': 'Restored {ok} item(s){note}',
      'err.restore': 'Restore failed: {message}',
      'err.purged': 'Deleted {n} permanently',
      'err.emptied': 'Emptied {n} item(s)',
      'err.emptyFail': 'Empty failed: {message}',
      'err.wsPartial': 'Deleted with {n} member-session failures: {errors}',
      'err.timeout': 'Request timed out: the host may still be processing in the background — check the trash or the diagnostic log later.',
      'trash.sizeUnknown': 'unknown size',
      'trash.title': 'Trash ({n})',
      'trash.ariaLabel': 'Trash',
      'trash.loading': 'Loading…',
      'trash.empty': 'The trash is empty. Sessions and workspaces deleted with this plugin appear here; restore or delete them permanently.',
      'trash.selectAll': 'Select all / none',
      'trash.hint': 'Tick rows to restore or delete permanently; "Empty all" clears everything.',
      'trash.kindWorkspace': 'Workspace',
      'trash.kindSession': 'Session',
      'trash.members': '{count} member sessions',
      'trash.oneSession': '1 session',
      'trash.deletedAt': 'deleted {at}',
      'trash.close': 'Close',
      'trash.emptyAll': 'Empty all',
      'trash.emptyAllConfirm': 'Confirm empty all',
      'trash.purge': 'Delete permanently',
      'trash.restore': 'Restore',
      'trash.working': 'Working…',
      'ws.title': 'Deep delete workspace',
      'ws.bodyWithCount': 'Deletes {count} member sessions (archived included); logs, caches and the workspace directory go to the in-app trash (restorable).',
      'ws.bodyNoCount': 'Deletes the member sessions (archived included); logs, caches and the workspace directory go to the in-app trash (restorable).',
      'ws.activeWarn': 'An active member session refuses the whole operation; stop it first.',
      'ok': 'OK',
      'cancel': 'Cancel',
      'deleting': 'Deleting…',
      'openTrash': 'Open trash…',
      'menu.delete': 'Delete session (dsh-purge-del)',
      'menu.wsDeep': 'Deep delete workspace (dsh-purge-del)',
      'purge.title': 'Delete session',
      'purge.untitled': '(untitled session)',
      'purge.checking': 'Checking…',
      'purge.gone': 'This session is already gone from the persisted records; only leftover disk files and accounting will be cleaned.',
      'purge.active': 'This session is running ({kinds}); stop it before deleting.',
      'purge.activeAny': 'work in progress',
      'purge.workspace': 'Workspace: {name}',
      'purge.archived': 'Status: archived',
      'purge.body': 'Session log, projection cache and workspace accounting will be removed; files go to the in-app trash (plugin page -> trash to restore or delete permanently). The page reloads after deletion.',
      'purge.children': 'Subagent sessions ({n})',
      'purge.childrenHint': 'All ticked by default; running children are skipped and reported.',
      'purge.childRunning': ' · running',
      'purge.schedule': '{n} unfinished schedule tasks reference this session ({titles}); they will lose their target after deletion.',
      'purge.delete': 'Delete',
      'settings.open': 'Settings…',
      'settings.title': 'Settings',
      'settings.ask': 'Ask before deleting',
      'settings.askHint': 'Off = the menu deletes directly; running sessions are still refused.',
      'settings.cascade': 'Cascade subagents without asking',
      'settings.cascadeHint': 'On = subagent sessions are deleted with the parent, without listing them.',
      'settings.save': 'Save',
      'settingsNav': 'Thorough cleanup',
      'space.title': 'Thorough cleanup (dsh-purge-del)',
      'space.desc': 'Real deletion of sessions and workspaces, the in-app trash, and delete-behaviour switches.',
    },
    }
    /** @type {(key: string, params?: Record<string, string | number>) => string} */
    let localeT = (key) => key
    /** @param {string} key @param {Record<string, string | number>} [params] */
    function T(key, params) {
      return params === undefined ? localeT(key) : localeT(key, params)
    }

    /**
     * Report one diagnostic line to the host, which appends it to
     * `<DSH_HOME>/storages/dsh-purge-del-client.log`. Fire-and-forget: a
     * failed report must never disturb the action it is describing.
     * @param {string} event
     * @param {unknown} [detail]
     */
    function report(event, detail) {
      try {
        void fetch(LOG_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, detail: detail === undefined ? null : detail }),
        }).catch(() => {})
      } catch {
        // ignore
      }
    }

    // ---------------------------------------------------------------- state

    /** @typedef {{sessionId: string, displayTitle: string}} DeleteTarget */
    /** @type {{open: boolean, loading: boolean, target: DeleteTarget | null, inspect: any, selected: Set<string>, working: boolean, error: string | null}} */
    let state = { open: false, loading: false, target: null, inspect: null, selected: new Set(), working: false, error: null }
    const listeners = new Set()

    /** @param {Partial<typeof state>} next */
    function patch(next) {
      state = { ...state, ...next }
      for (const listener of listeners) listener()
    }

    /** @param {(listener: () => void) => void} subscribe @returns {() => void} */
    function useDialog() {
      const [, setTick] = React.useState(0)
      React.useEffect(() => {
        const listener = () => { setTick((value) => value + 1) }
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }, [])
      return state
    }

    /** Reload the shell so host-pushed lists drop deleted rows for good. */
    function reloadShell() {
      globalThis.location?.reload?.()
    }

    /**
     * Ask the client session service to re-pull its list from the host. The
     * sidebar rows come from this client-side snapshot; host mutations alone
     * do not always push a list frame, which is how deleted/restored sessions
     * used to linger as ghost rows or stay invisible until a page reload.
     *
     * `appCtx` is captured in apply(): module-scope helpers have no ctx in
     * scope, and the 13:45 run proved it ("ctx is not defined").
     */
    /** @type {any} */
    let appCtx = null

    function refreshSessionList() {
      try {
        const sessions = appCtx === null ? null : appCtx.get('sessions')
        if (sessions !== null && typeof sessions === 'object' && typeof sessions.refresh === 'function') {
          void Promise.resolve(sessions.refresh()).catch(() => {})
        } else {
          report('sessions.refresh.unavailable', { type: typeof sessions })
        }
      } catch (error) {
        report('sessions.refresh.failed', { message: error instanceof Error ? error.message : String(error) })
      }
    }

    /**
     * Fetch with an abort deadline. A hung host request must not pin the
     * dialog in its working state forever: on timeout the caller releases
     * the working flag and shows the timeout note instead.
     * @param {string} path
     * @param {object} body
     * @param {number} [ms]
     */
    async function postTimed(path, body, ms) {
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort() }, ms === undefined ? 15000 : ms)
      try {
        const response = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
        const text = await response.text()
        let parsed = null
        try { parsed = JSON.parse(text) } catch { parsed = null }
        return { response, parsed, text }
      } catch (error) {
        if (controller.signal.aborted) throw new Error('__timeout__')
        throw error
      } finally {
        clearTimeout(timer)
      }
    }

    // Conditional refresh: a full page reload wipes every tab's ephemeral
    // state (composer drafts, scroll, tab selection), so it only fires when
    // the conversation the user is looking at is itself among the deleted or
    // restored ids. The selection probe below captures that conversation from
    // the `conversation.composer.dock` seat, which receives `sessionId`.

    /** @type {string | null} */
    let openSessionId = null

    /** @param {string[]} affectedIds */
    function reloadIfOpen(affectedIds) {
      if (openSessionId !== null && affectedIds.includes(openSessionId)) {
        report('reload.fired', { open: openSessionId, affected: affectedIds.length })
        reloadShell()
        return true
      }
      report('reload.skipped', { open: openSessionId, affected: affectedIds.length })
      return false
    }

    /** Captures the session the conversation view currently shows. */
    function SelectionProbe({ sessionId }) {
      React.useEffect(() => {
        if (typeof sessionId === 'string' && sessionId !== '') openSessionId = sessionId
        return () => {
          if (openSessionId === sessionId) openSessionId = null
        }
      }, [sessionId])
      return null
    }

    // -------------------------------------------------------- single delete

    /** @param {DeleteTarget} target */
    async function openDialog(target) {
      patch({ open: true, loading: true, target, inspect: null, selected: new Set(), working: false, error: null })
      report('dialog.open', target.sessionId)
      try {
        const response = await fetch(INSPECT_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: target.sessionId }),
        })
        const text = await response.text()
        let body = null
        try { body = JSON.parse(text) } catch { body = null }
        if (!response.ok) {
          patch({
            loading: false,
            error: body?.error ?? T('err.checkHttp', { status: response.status }),
          })
          report('dialog.inspect.failed', { status: response.status, text: text.slice(0, 400) })
          return
        }
        const selected = new Set((body?.children ?? []).map((child) => child.id))
        patch({ loading: false, inspect: body, selected })
        report('dialog.inspect.ok', { children: (body?.children ?? []).length, scheduleRefs: (body?.scheduleRefs ?? []).length })
      } catch (error) {
        patch({ loading: false, error: T('err.check', { message: error instanceof Error ? error.message : String(error) }) })
        report('dialog.inspect.throw', error instanceof Error ? error.message : String(error))
      }
    }

    function closeDialog() {
      if (state.working) return
      patch({ open: false, error: null })
      report('dialog.close')
    }

    /** @param {string} childId */
    function toggleChild(childId) {
      const selected = new Set(state.selected)
      if (selected.has(childId)) selected.delete(childId)
      else selected.add(childId)
      patch({ selected })
    }

    async function confirmDelete() {
      const target = state.target
      if (target === null || state.working) return
      patch({ working: true, error: null })
      report('delete.start', target.sessionId)
      try {
        const { response, parsed: body, text } = await postTimed(DELETE_ENDPOINT, {
          sessionId: target.sessionId,
          recycle: true,
          childSessionIds: [...state.selected],
        })
        if (response.ok && body?.ok) {
          report('delete.done', { removed: body.removed, caches: body.caches, children: body.children, staging: body.staging })
          const deletedIds = [target.sessionId]
          if (Array.isArray(body?.children)) {
            for (const child of body.children) {
              if (child.skipped === undefined && typeof child.id === 'string') deletedIds.push(child.id)
            }
          }
          // Close and release before the conditional reload: the reload used
          // to mask this by tearing the page down; without it the dialog
          // would stay pinned in its working state forever.
          patch({ open: false, working: false, error: null })
          reloadIfOpen(deletedIds)
          refreshSessionList()
          return
        }
        const skipped = Array.isArray(body?.children)
          ? body.children.filter((child) => child.skipped !== undefined)
          : []
        const skippedNote = skipped.length > 0
          ? T('err.skipped', { list: skipped.map((child) => `${child.id.slice(0, 12)}… ${child.skipped === 'active' ? T('err.skippedActive') : T('err.skippedFailed')}`).join('; ') })
          : ''
        patch({ working: false, error: `${body?.error ?? T('err.deleteHttp', { status: response.status })}${skippedNote}` })
        report('delete.failed', { status: response.status, text: text.slice(0, 400) })
      } catch (error) {
        patch({
          working: false,
          error: error instanceof Error && error.message === '__timeout__'
            ? T('err.timeout')
            : T('err.delete', { message: error instanceof Error ? error.message : String(error) }),
        })
        report('delete.throw', error instanceof Error ? error.message : String(error))
      }
    }

    // ------------------------------------------------------------ styling

    const itemStyle = {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      width: '100%',
      padding: '6px 10px',
      border: 'none',
      borderRadius: '6px',
      background: 'transparent',
      color: 'var(--dsw-alias-label-primary)',
      font: 'inherit',
      fontSize: '13px',
      lineHeight: '18px',
      textAlign: 'left',
      cursor: 'pointer',
    }

    const TRASH_PATHS = ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13', 'M9 7V4h6v3']

    /** @param {number} [edge] @param {string} [color] */
    function trashGlyph(edge, color) {
      return h('svg', {
        width: edge === undefined ? 15 : edge,
        height: edge === undefined ? 15 : edge,
        viewBox: '0 0 24 24', fill: 'none',
        stroke: color === undefined ? 'var(--dsw-alias-state-error-primary, #d05a5a)' : color,
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, flexShrink: 0,
      }, TRASH_PATHS.map((d) => h('path', { key: d, d })))
    }

    const maskStyle = {
      position: 'fixed',
      inset: 0,
      // Above the DSH settings panel (SettingsRoot.module.css uses 1000), so
      // the plugin dialogs stay on top when opened from inside settings.
      zIndex: 1100,
      // The shell.overlay layer is click-through; entries opt back in.
      pointerEvents: 'auto',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px',
      boxSizing: 'border-box',
      // The shipped scrim token (rgba(0,0,0,0.24)); `--dsw-alias-bg-overlay` is
      // an OPAQUE popover surface color and would wall off the whole app.
      background: 'var(--dsw-alias-bg-mask-1)',
    }

    /**
     * Wrap a shell.overlay dialog so it renders through the document portal
     * when the slot offers one: the overlay layer is a stacking context at
     * z-index 20 (AppFrame.module.css `.overlayLayer`), so an inner z-index
     * cannot outrank the settings panel (1000) or the sidebar (71) from
     * inside it. Portaling to the document body escapes that context.
     * @param {FC<any>} Component
     */
    function withPortal(Component) {
      return function PortalWrapper(props) {
        const Portal = typeof props?.useDocumentPortal === 'function' ? props.useDocumentPortal() : null
        const tree = h(Component, props)
        return Portal === null ? tree : h(Portal, null, tree)
      }
    }

    const cardStyle = {
      width: 'min(480px, 100%)',
      maxHeight: '80vh',
      overflowY: 'auto',
      boxSizing: 'border-box',
      padding: '20px 22px 16px',
      borderRadius: '14px',
      border: '1px solid var(--dsw-alias-border-l4)',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
      boxShadow: '0 18px 48px rgba(0, 0, 0, 0.28)',
      font: 'inherit',
    }

    const titleStyle = { fontSize: '15px', fontWeight: 600, lineHeight: '22px', wordBreak: 'break-all' }
    const bodyStyle = { marginTop: '10px', fontSize: '13px', lineHeight: '21px', color: 'var(--dsw-alias-label-secondary)' }
    const warnStyle = { marginTop: '8px', color: 'var(--dsw-alias-state-error-primary)' }
    const sectionStyle = { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--dsw-alias-border-l4)' }
    const rowStyle = { display: 'flex', alignItems: 'flex-start', gap: '8px', marginTop: '6px', fontSize: '13px', lineHeight: '19px' }
    const footerStyle = { marginTop: '18px', display: 'flex', justifyContent: 'flex-end', gap: '8px' }

    /** @param {{primary?: boolean}} look @returns {object} */
    function buttonStyle(look) {
      return {
        padding: '7px 16px',
        borderRadius: '8px',
        border: look.primary ? '1px solid transparent' : '1px solid var(--dsw-alias-border-l4)',
        background: look.primary ? 'var(--dsw-alias-state-error-primary)' : 'transparent',
        color: look.primary ? '#fff' : 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '20px',
        cursor: look.disabled ? 'default' : 'pointer',
        opacity: look.disabled ? 0.6 : 1,
      }
    }

    // ------------------------------------------------------------ components

    // --- in-app trash (M3) ---------------------------------------------------

    /** @type {{open: boolean, loading: boolean, entries: Array<object>, sel: Set<string>, working: boolean, progress: string, error: string | null, confirmEmpty: boolean, wsOpen: boolean, wsId: string, wsTitle: string, wsPath: string | null, wsCount: number | null, wsWorking: boolean, wsError: string | null, stOpen: boolean, stAsk: boolean, stCascade: boolean, stWorking: boolean, stError: string | null}} */
    let center = {
      open: false, loading: false, entries: [], sel: new Set(),
      working: false, progress: '', error: null, confirmEmpty: false,
      wsOpen: false, wsId: '', wsTitle: '', wsPath: null, wsCount: null,
      wsWorking: false, wsError: null,
      stOpen: false, stAsk: true, stCascade: false, stWorking: false, stError: null,
    }
    const centerListeners = new Set()

    /** @param {Partial<typeof center>} next */
    function patchCenter(next) {
      center = { ...center, ...next }
      for (const listener of centerListeners) listener()
    }

    /** @returns {typeof center} */
    function useCenter() {
      const [, setTick] = React.useState(0)
      React.useEffect(() => {
        const listener = () => { setTick((value) => value + 1) }
        centerListeners.add(listener)
        return () => { centerListeners.delete(listener) }
      }, [])
      return center
    }

    async function openTrash() {
      patchCenter({ open: true, loading: true, entries: [], sel: new Set(), working: false, progress: '', error: null, confirmEmpty: false })
      report('trash.open')
      try {
        const response = await fetch(TRASH_LIST_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        const text = await response.text()
        let body = null
        try { body = JSON.parse(text) } catch { body = null }
        if (!response.ok || body === null) {
          patchCenter({ loading: false, error: T('err.loadHttp', { status: response.status }) })
          report('trash.list.failed', { status: response.status, text: text.slice(0, 300) })
          return
        }
        patchCenter({ loading: false, entries: body.entries ?? [] })
        report('trash.list.ok', body.total)
      } catch (error) {
        patchCenter({ loading: false, error: T('err.load', { message: error instanceof Error ? error.message : String(error) }) })
      }
    }

    function closeTrash() {
      if (center.working) return
      patchCenter({ open: false, error: null, confirmEmpty: false })
      report('trash.close')
    }

    /** @param {string} id */
    function toggleTrash(id) {
      const next = new Set(center.sel)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      patchCenter({ sel: next })
    }

    /** @param {string[]} ids */
    function toggleTrashAll(ids) {
      const all = ids.length > 0 && ids.every((id) => center.sel.has(id))
      patchCenter({ sel: all ? new Set() : new Set(ids) })
    }

    /** @param {string} path @param {object} body @param {string} event */
    async function postTrash(path, body, event) {
      const timed = await postTimed(path, body)
      const response = timed.response
      const text = timed.text
      const parsed = timed.parsed
      if (!response.ok || parsed === null) {
        throw new Error(`HTTP ${response.status}${text.trim() ? `: ${text.slice(0, 160)}` : ''}`)
      }
      report(event, parsed)
      return parsed
    }

    async function restoreSelected() {
      const ids = [...center.sel]
      if (ids.length === 0 || center.working) return
      patchCenter({ working: true, error: null, progress: '' })
      report('trash.restore.start', ids.length)
      try {
        const body = await postTrash(TRASH_RESTORE_ENDPOINT, { ids }, 'trash.restore.done')
        const failed = (body.results ?? []).filter((row) => !row.ok)
        const notes = failed.length > 0
          ? T('err.restoreFailed', { n: failed.length, errors: failed.slice(0, 3).map((row) => row.error).join('; ') })
          : ''
        patchCenter({
          working: false,
          progress: T('err.restored', { ok: ids.length - failed.length, note: notes ? ` ${notes}` : '' }),
          error: failed.length > 0 ? notes : null,
          confirmEmpty: false,
        })
        await openTrash()
        if (failed.length === 0) reloadIfOpen(ids)
        refreshSessionList()
      } catch (error) {
        patchCenter({
          working: false,
          error: error instanceof Error && error.message === '__timeout__'
            ? T('err.timeout')
            : T('err.restore', { message: error instanceof Error ? error.message : String(error) }),
        })
      }
    }

    async function purgeSelected() {
      const ids = [...center.sel]
      if (ids.length === 0 || center.working) return
      patchCenter({ working: true, error: null, progress: '', confirmEmpty: false })
      report('trash.purge.start', ids.length)
      try {
        const body = await postTrash(TRASH_EMPTY_ENDPOINT, { ids }, 'trash.purge.done')
        patchCenter({ working: false, progress: T('err.purged', { n: body.removed }), error: null })
        await openTrash()
        refreshSessionList()
      } catch (error) {
        patchCenter({
          working: false,
          error: error instanceof Error && error.message === '__timeout__'
            ? T('err.timeout')
            : T('err.delete', { message: error instanceof Error ? error.message : String(error) }),
        })
      }
    }

    async function emptyAll() {
      if (center.working) return
      if (!center.confirmEmpty) {
        // Two-step: the first click arms, the second commits.
        patchCenter({ confirmEmpty: true, error: null })
        return
      }
      patchCenter({ working: true, error: null, progress: '' })
      report('trash.empty.start')
      try {
        const body = await postTrash(TRASH_EMPTY_ENDPOINT, { all: true }, 'trash.empty.done')
        patchCenter({ working: false, progress: T('err.emptied', { n: body.removed }), error: null, confirmEmpty: false })
        await openTrash()
        refreshSessionList()
      } catch (error) {
        patchCenter({
          working: false,
          error: error instanceof Error && error.message === '__timeout__'
            ? T('err.timeout')
            : T('err.emptyFail', { message: error instanceof Error ? error.message : String(error) }),
        })
      }
    }

    function openWorkspaceDeepDelete(row) {
      patchCenter({
        wsOpen: true,
        wsId: row.id,
        wsTitle: row.title ?? row.id,
        wsPath: row.path ?? null,
        wsCount: typeof row.sessionCount === 'number' ? row.sessionCount : null,
        wsWorking: false,
        wsError: null,
      })
      report('center.ws.open', row.id)
    }

    function closeWorkspaceDeepDelete() {
      if (center.wsWorking) return
      patchCenter({ wsOpen: false, wsError: null })
    }

    async function confirmWorkspaceDeepDelete() {
      if (center.wsWorking || center.wsId === '') return
      patchCenter({ wsWorking: true, wsError: null })
      report('center.ws.start', center.wsId)
      try {
        const timed = await postTimed(DELETE_WORKSPACE_ENDPOINT, {
          workspaceId: center.wsId,
          includeDirectory: true,
          recycle: true,
        })
        const response = timed.response
        const text = timed.text
        const body = timed.parsed
        if (response.ok && body?.ok) {
          const failed = (body.members ?? []).filter((member) => !member.ok)
          report('center.ws.done', { id: center.wsId, failed: failed.length })
          if (failed.length > 0) {
            patchCenter({ wsWorking: false, wsError: T('err.wsPartial', { n: failed.length, errors: failed.slice(0, 3).map((member) => member.error).join('; ') }) })
            return
          }
          patchCenter({ wsOpen: false, wsError: null })
          reloadIfOpen((body.members ?? []).filter((member) => member.ok && typeof member.id === 'string').map((member) => member.id))
          refreshSessionList()
          return
        }
        patchCenter({ wsWorking: false, wsError: body?.error ?? T('err.deleteHttp', { status: response.status }) })
        report('center.ws.failed', { status: response.status, text: text.slice(0, 300) })
      } catch (error) {
        patchCenter({
          wsWorking: false,
          wsError: error instanceof Error && error.message === '__timeout__'
            ? T('err.timeout')
            : T('err.delete', { message: error instanceof Error ? error.message : String(error) }),
        })
      }
    }

    /** @param {number | undefined | null} bytes @returns {string} */
    function formatSize(bytes) {
      if (typeof bytes !== 'number' || bytes <= 0) return T('trash.sizeUnknown')
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    }

    /** @param {string | undefined | null} iso @returns {string} */
    function formatTime(iso) {
      if (typeof iso !== 'string') return '—'
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return iso
      const pad = (value) => String(value).padStart(2, '0')
      return `${date.getMonth() + 1}-${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /** The in-app trash dialog (slot: shell.overlay). */
    function TrashDialog() {
      const current = useCenter()
      if (!current.open) return null
      const entries = current.entries
      const ids = entries.map((entry) => entry.id)
      return h('div', { style: maskStyle, onClick: () => closeTrash() },
        h('div', { style: { ...cardStyle, width: 'min(560px, 100%)' }, onClick: (event) => event.stopPropagation(), role: 'dialog', 'aria-modal': true, 'aria-label': T('trash.ariaLabel') },
          h('div', { style: titleStyle }, T('trash.title', { n: entries.length })),
          current.loading
            ? h('div', { style: bodyStyle }, T('trash.loading'))
            : entries.length === 0
              ? h('div', { style: bodyStyle }, T('trash.empty'))
              : h(React.Fragment, null,
                h('div', { style: { ...bodyStyle, display: 'flex', alignItems: 'center', gap: '8px' } },
                  h('button', {
                    type: 'button',
                    style: { border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', font: 'inherit', fontSize: '12px', cursor: 'pointer', padding: 0 },
                    disabled: current.working,
                    onClick: () => toggleTrashAll(ids),
                  }, T('trash.selectAll')),
                  h('span', { style: { opacity: 0.75 } }, T('trash.hint')),
                ),
                ...entries.map((entry) => h('label', { key: entry.id, style: { ...rowStyle, alignItems: 'center' } },
                  h('input', {
                    type: 'checkbox',
                    checked: current.sel.has(entry.id),
                    disabled: current.working,
                    onChange: () => toggleTrash(entry.id),
                  }),
                  h('span', { style: { flex: 1, minWidth: 0 } },
                    h('span', { style: { fontWeight: 600 } }, T(entry.kind === 'workspace' ? 'trash.kindWorkspace' : 'trash.kindSession')),
                    h('span', null, ` ${entry.title ?? entry.id}`),
                    h('span', { style: { opacity: 0.7 } },
                      ` · ${entry.kind === 'workspace' ? T('trash.members', { count: entry.sessionCount }) : T('trash.oneSession')} · ${formatSize(entry.sizeBytes)} · ${T('trash.deletedAt', { at: formatTime(entry.deletedAt) })}`),
                  ),
                )),
              ),
          current.error !== null || current.progress !== ''
            ? h('div', { style: { ...(current.error !== null ? warnStyle : bodyStyle) } }, current.error ?? current.progress)
            : null,
          h('div', { style: footerStyle },
            h('button', { type: 'button', style: buttonStyle({}), disabled: current.working, onClick: () => closeTrash() }, T('trash.close')),
            h('button', {
              type: 'button',
              style: buttonStyle({}),
              disabled: current.working || entries.length === 0,
              onClick: () => { void emptyAll() },
            }, current.confirmEmpty ? T('trash.emptyAllConfirm') : T('trash.emptyAll')),
            h('button', {
              type: 'button',
              style: buttonStyle({}),
              disabled: current.working || current.sel.size === 0,
              onClick: () => { void purgeSelected() },
            }, T('trash.purge')),
            h('button', {
              type: 'button',
              style: buttonStyle({ primary: true }),
              disabled: current.working || current.loading || current.sel.size === 0,
              onClick: () => { void restoreSelected() },
            }, current.working ? (current.progress || T('trash.working')) : T('trash.restore')),
          ),
        ),
      )
    }

    /** The workspace deep-delete confirmation (slot: shell.overlay). */
    function WorkspaceDeepDeleteDialog() {
      const current = useCenter()
      if (!current.wsOpen) return null
      return h('div', { style: maskStyle, onClick: () => closeWorkspaceDeepDelete() },
        h('div', { style: cardStyle, onClick: (event) => event.stopPropagation(), role: 'dialog', 'aria-modal': true, 'aria-label': T('ws.title') },
          h('div', { style: titleStyle }, T('ws.title')),
          h('div', { style: bodyStyle },
            h('span', { style: { fontWeight: 600, wordBreak: 'break-all', color: 'var(--dsw-alias-brand-primary)' } }, current.wsTitle),
            current.wsPath !== null
              ? h('div', { style: { marginTop: '2px', fontSize: '12px', opacity: 0.75, wordBreak: 'break-all' } }, current.wsPath)
              : null,
          ),
          h('div', { style: bodyStyle },
            current.wsCount !== null
              ? T('ws.bodyWithCount', { count: current.wsCount })
              : T('ws.bodyNoCount'),
            h('div', { style: { marginTop: '6px' } }, T('ws.activeWarn')),
          ),
          current.wsError !== null ? h('div', { style: warnStyle }, current.wsError) : null,
          h('div', { style: footerStyle },
            // Refused or failed: the retry button is meaningless, so the
            // dialog collapses to a single acknowledge button that closes it.
            current.wsError !== null
              ? h('button', { type: 'button', style: buttonStyle({ primary: true }), onClick: () => closeWorkspaceDeepDelete() }, T('ok'))
              : h(React.Fragment, null,
                h('button', { type: 'button', style: buttonStyle({}), disabled: current.wsWorking, onClick: () => closeWorkspaceDeepDelete() }, T('cancel')),
                h('button', {
                  type: 'button',
                  style: buttonStyle({ primary: true, disabled: current.wsWorking }),
                  disabled: current.wsWorking,
                  onClick: () => { void confirmWorkspaceDeepDelete() },
                }, current.wsWorking ? T('deleting') : T('trash.purge')),
              ),
          ),
        ),
      )
    }

    /** The settings-nav icon (slot: settings.section.icon), id-addressed. */
    function SettingsSectionTrashIcon({ size, active }) {
      const edge = typeof size === 'number' && size > 0 ? size : 16
      return trashGlyph(edge, active
        ? 'var(--dsw-alias-label-primary)'
        : 'var(--dsw-alias-label-secondary)')
    }

    /** The plugin's dedicated space inside the DSH settings page. */
    function PurgeSpaceSection() {
      return h('div', null,
        h('div', { style: titleStyle }, T('space.title')),
        h('div', { style: bodyStyle }, T('space.desc')),
        h('div', { style: { display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' } },
          h('button', { type: 'button', style: buttonStyle({ primary: true }), onClick: () => { void openTrash() } }, T('openTrash')),
          h('button', {
            type: 'button',
            style: buttonStyle({}),
            onClick: () => {
              patchCenter({ stOpen: true, stError: null })
              void loadSettings()
            },
          }, T('settings.title')),
        ),
      )
    }

    // --- plugin settings (M3b) ------------------------------------------------
    // Switches live in their own storage file; the client reads them at apply
    // and whenever the settings dialog opens.

    async function loadSettings() {
      try {
        const response = await fetch(SETTINGS_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        const text = await response.text()
        let body = null
        try { body = JSON.parse(text) } catch { body = null }
        if (response.ok && body?.settings) {
          patchCenter({
            stAsk: body.settings.askBeforeDelete === true,
            stCascade: body.settings.cascadeChildren === true,
          })
          report('settings.load.ok', body.settings)
          return
        }
        report('settings.load.failed', { status: response.status })
      } catch (error) {
        report('settings.load.throw', error instanceof Error ? error.message : String(error))
      }
    }

    async function saveSettings() {
      patchCenter({ stWorking: true, stError: null })
      report('settings.save.start')
      try {
        const response = await fetch(SETTINGS_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ askBeforeDelete: center.stAsk, cascadeChildren: center.stCascade }),
        })
        const text = await response.text()
        let body = null
        try { body = JSON.parse(text) } catch { body = null }
        if (response.ok && body?.settings) {
          patchCenter({
            stWorking: false,
            stOpen: false,
            stError: null,
            stAsk: body.settings.askBeforeDelete === true,
            stCascade: body.settings.cascadeChildren === true,
          })
          report('settings.save.ok', body.settings)
          return
        }
        patchCenter({ stWorking: false, stError: T('err.checkHttp', { status: response.status }) })
        report('settings.save.failed', { status: response.status })
      } catch (error) {
        patchCenter({ stWorking: false, stError: T('err.check', { message: error instanceof Error ? error.message : String(error) }) })
      }
    }

    /** The plugin settings dialog (slot: shell.overlay). */
    function SettingsDialog() {
      const current = useCenter()
      if (!current.stOpen) return null
      return h('div', { style: maskStyle, onClick: () => patchCenter({ stOpen: false, stError: null }) },
        h('div', { style: cardStyle, onClick: (event) => event.stopPropagation(), role: 'dialog', 'aria-modal': true, 'aria-label': T('settings.title') },
          h('div', { style: titleStyle }, T('settings.title')),
          h('label', { style: rowStyle },
            h('input', {
              type: 'checkbox',
              checked: current.stAsk,
              disabled: current.stWorking,
              onChange: (event) => patchCenter({ stAsk: event.target.checked === true }),
            }),
            h('span', null,
              h('span', { style: { fontWeight: 600 } }, T('settings.ask')),
              h('span', { style: { display: 'block', opacity: 0.75 } }, T('settings.askHint')),
            ),
          ),
          h('label', { style: { ...rowStyle, marginTop: '8px' } },
            h('input', {
              type: 'checkbox',
              checked: current.stCascade,
              disabled: current.stWorking,
              onChange: (event) => patchCenter({ stCascade: event.target.checked === true }),
            }),
            h('span', null,
              h('span', { style: { fontWeight: 600 } }, T('settings.cascade')),
              h('span', { style: { display: 'block', opacity: 0.75 } }, T('settings.cascadeHint')),
            ),
          ),
          current.stError !== null ? h('div', { style: warnStyle }, current.stError) : null,
          h('div', { style: footerStyle },
            h('button', { type: 'button', style: buttonStyle({}), disabled: current.stWorking, onClick: () => patchCenter({ stOpen: false, stError: null }) }, T('cancel')),
            h('button', {
              type: 'button',
              style: buttonStyle({ primary: true, disabled: current.stWorking }),
              disabled: current.stWorking,
              onClick: () => { void saveSettings() },
            }, current.stWorking ? T('trash.working') : T('settings.save')),
          ),
        ),
      )
    }

    /**
     * Ask-off path: skip the confirmation dialog and delete directly.
     * Children follow the cascade switch; a refusal opens the dialog with the
     * error preset so the reason is still visible.
     * @param {DeleteTarget} target
     */
    async function directDelete(target) {
      report('direct.start', target.sessionId)
      try {
        const inspectResponse = await fetch(INSPECT_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: target.sessionId }),
        })
        const inspectText = await inspectResponse.text()
        let inspect = null
        try { inspect = JSON.parse(inspectText) } catch { inspect = null }
        const childIds = center.stCascade ? (inspect?.children ?? []).map((child) => child.id) : []
        const timed = await postTimed(DELETE_ENDPOINT, { sessionId: target.sessionId, childSessionIds: childIds })
        const response = timed.response
        const text = timed.text
        const body = timed.parsed
        if (response.ok && body?.ok !== false) {
          report('direct.done', { sessionId: target.sessionId, children: childIds.length })
          patch({ open: false, working: false, error: null })
          reloadIfOpen([target.sessionId, ...childIds])
          refreshSessionList()
          return
        }
        patch({
          open: true,
          loading: false,
          target,
          inspect,
          selected: new Set(),
          working: false,
          error: body?.error ?? T('err.deleteHttp', { status: response.status }),
        })
        report('direct.failed', { status: response.status, text: text.slice(0, 300) })
      } catch (error) {
        patch({
          open: true,
          loading: false,
          target,
          inspect: null,
          selected: new Set(),
          working: false,
          error: error instanceof Error && error.message === '__timeout__'
            ? T('err.timeout')
            : T('err.delete', { message: error instanceof Error ? error.message : String(error) }),
        })
      }
    }

    /** The session row menu entry (slot: sidebar.workspaces.session.menu.item). */
    function PurgeMenuItem({ sessionId, displayTitle, useMenuOpenState }) {
      const [, setMenuOpen] = useMenuOpenState()
      return h('button', {
        type: 'button',
        role: 'menuitem',
        style: itemStyle,
        'aria-label': T('purge.title'),
        onMouseEnter: (event) => { event.currentTarget.style.background = 'var(--dsw-alias-interactive-bg-hover)' },
        onMouseLeave: (event) => { event.currentTarget.style.background = 'transparent' },
        onClick: (event) => {
          event.preventDefault()
          event.stopPropagation()
          setMenuOpen(false)
          const target = { sessionId, displayTitle: displayTitle ?? '' }
          if (center.stAsk) void openDialog(target)
          else void directDelete(target)
        },
      }, trashGlyph(), h('span', null, T('menu.delete')))
    }

    /** The confirmation dialog (slot: shell.overlay); renders nothing while closed. */
    function PurgeDialog() {
      const current = useDialog()
      if (!current.open) return null
      const inspect = current.inspect
      const target = current.target
      const title = (target?.displayTitle ?? '').trim() !== '' ? target.displayTitle : (inspect?.title ?? T('purge.untitled'))
      const busy = current.working || current.loading
      const activeBlocked = inspect?.active === true
      const children = inspect?.children ?? []
      const scheduleRefs = inspect?.scheduleRefs ?? []
      const activeScheduleRefs = scheduleRefs.filter((ref) => ref.status !== 'ended')
      return h('div', { style: maskStyle, onClick: () => closeDialog() },
        h('div', { style: cardStyle, onClick: (event) => event.stopPropagation(), role: 'dialog', 'aria-modal': true, 'aria-label': T('purge.title') },
          h('div', { style: titleStyle }, T('purge.title')),
          h('div', { style: bodyStyle },
            h('span', { style: { fontWeight: 600, wordBreak: 'break-all', color: 'var(--dsw-alias-brand-primary)' } }, title),
            h('div', { style: { marginTop: '2px', fontSize: '12px', opacity: 0.75, wordBreak: 'break-all' } }, target?.sessionId ?? ''),
          ),
          current.loading
            ? h('div', { style: bodyStyle }, T('purge.checking'))
            : h(React.Fragment, null,
              inspect?.exists === false
                ? h('div', { style: warnStyle }, T('purge.gone'))
                : null,
              activeBlocked
                ? h('div', { style: warnStyle }, T('purge.active', { kinds: inspect.activityKinds ?? T('purge.activeAny') }))
                : null,
              h('div', { style: bodyStyle },
                inspect?.workspace ? h('div', null, T('purge.workspace', { name: inspect.workspace })) : null,
                inspect?.archived ? h('div', null, T('purge.archived')) : null,
                h('div', { style: { marginTop: '6px' } }, T('purge.body')),
              ),
              children.length > 0
                ? h('div', { style: sectionStyle },
                  h('div', { style: { fontSize: '13px', fontWeight: 600 } }, T('purge.children', { n: children.length })),
                  h('div', { style: { ...bodyStyle, marginTop: '4px' } }, T('purge.childrenHint')),
                  ...children.map((child) => h('label', { key: child.id, style: rowStyle },
                    h('input', {
                      type: 'checkbox',
                      checked: current.selected.has(child.id),
                      disabled: busy,
                      onChange: () => toggleChild(child.id),
                    }),
                    h('span', null,
                      `${' '.repeat(Math.max(0, child.depth - 1) * 2)}${child.id}`,
                      child.cwd ? h('span', { style: { opacity: 0.7 } }, ` · ${child.cwd}`) : null,
                      child.active ? h('span', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, T('purge.childRunning')) : null,
                    ),
                  )),
                )
                : null,
              activeScheduleRefs.length > 0
                ? h('div', { style: { ...sectionStyle, color: 'var(--dsw-alias-state-error-primary)' } },
                  T('purge.schedule', { n: activeScheduleRefs.length, titles: activeScheduleRefs.map((ref) => ref.title ?? ref.id).join('、') }),
                )
                : null,
            ),
          current.error !== null ? h('div', { style: warnStyle }, current.error) : null,
          h('div', { style: footerStyle },
            // Same rule as the workspace dialog: a refusal collapses the
            // footer to one acknowledge button that closes the dialog.
            current.error !== null
              ? h('button', { type: 'button', style: buttonStyle({ primary: true }), onClick: closeDialog }, T('ok'))
              : h(React.Fragment, null,
                h('button', { type: 'button', style: buttonStyle({}), disabled: busy, onClick: closeDialog }, T('cancel')),
                h('button', {
                  type: 'button',
                  style: buttonStyle({ primary: true, disabled: busy || activeBlocked }),
                  disabled: busy || activeBlocked,
                  onClick: () => { void confirmDelete() },
                }, current.working ? T('deleting') : T('purge.delete')),
              ),
          ),
        ),
      )
    }

    // ---------------------------------------------------------------- apply

    return {
      inject: ['slots', 'contextMenus', 'locale'],
      apply(ctx) {
        appCtx = ctx
        report('apply.start')
        ctx.effect(() => ctx.locale.register(LOCALE_NS, STRINGS))
        localeT = ctx.locale.bind(LOCALE_NS)
        globalThis.addEventListener?.('error', (event) => {
          report('window.error', String(event?.message ?? event))
        })
        globalThis.addEventListener?.('unhandledrejection', (event) => {
          report('window.rejection', String(event?.reason?.message ?? event?.reason))
        })
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'dsh-purge-del',
          order: 410,
        }, PurgeMenuItem))
        // One inject call for the overlay seat: a second inject into the same
        // slot is asking for a registration collision, and several DSH builds
        // keep only the newest declaration per slot.
        ctx.slots.inject('shell.overlay', () => {
          const disposers = [
            ctx.slots.register({ name: 'shell.overlay', id: 'dsh-purge-del.dialog', order: 80 }, withPortal(PurgeDialog)),
            ctx.slots.register({ name: 'shell.overlay', id: 'dsh-purge-del.trash', order: 81 }, withPortal(TrashDialog)),
            ctx.slots.register({ name: 'shell.overlay', id: 'dsh-purge-del.ws-dialog', order: 82 }, withPortal(WorkspaceDeepDeleteDialog)),
            ctx.slots.register({ name: 'shell.overlay', id: 'dsh-purge-del.settings', order: 83 }, withPortal(SettingsDialog)),
          ]
          report('overlay.registered')
          return () => {
            for (const dispose of disposers) if (typeof dispose === 'function') dispose()
          }
        })
        // The cleanup center entry lives on this plugin's detail page.
        // The DSH settings page is the plugin's home now (user decision): the
        // nav entry lives in `settings.section` at order 40 (below 费用), its
        // trash icon in `settings.section.icon`, id-addressed like the shipped
        // sections. The plugin row links here through the settings shell.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-purge-del',
          order: 40,
          label: () => T('settingsNav'),
        }, PurgeSpaceSection))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'dsh-purge-del',
        }, SettingsSectionTrashIcon))
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-purge-del.probe',
          order: 90,
        }, SelectionProbe))
        void loadSettings()
        // The workspace row menu gains a deep-delete entry beside the shipped
        // rename(100)/archiveAll(250)/delete(300) rows: the same data-
        // contribution contract the host uses for its own workspace menu
        // items, so no DOM is touched.
        ctx.effect(() => ctx.contextMenus.register({
          id: 'workspace.deep-delete',
          target: 'workspace',
          order: 310,
          resolve: ({ workspaceId, displayTitle }) => [{
            id: 'deep-delete',
            label: T('menu.wsDeep'),
            icon: { key: 'workspace.delete' },
            danger: true,
            run: () => openWorkspaceDeepDelete({ id: workspaceId, title: displayTitle, path: null, sessionCount: null }),
          }],
        }), 'dsh-purge-del: workspace deep-delete menu action')
        report('apply.done')
      },
    }
  },
})
