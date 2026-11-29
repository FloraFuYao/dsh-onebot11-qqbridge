/**
 * Settings card for dsh-onebot11-qqbridge.
 *
 * Same visual language as the other two OneBot plugins: `oap-*` classes, theme
 * variables only, a status head, stat cards, collapsible advanced section and a
 * footer with the primary actions. The QR image is served by the host route, so
 * the browser never touches the kernel.
 */

window.__ModuleLoader__.load({
  id: 'dsh-onebot11-qqbridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect } = React

    const API = '/plugins/dsh-onebot11-qqbridge'
    const POLL_MS = 1500

    async function api(path, init) {
      const headers = init?.body ? { 'content-type': 'application/json' } : undefined
      const response = await fetch(`${API}${path}`, {
        ...init,
        headers: { ...headers, ...(init?.headers ?? {}) },
        cache: 'no-store',
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
      return body
    }

    function Stat(props) {
      return h(
        'div',
        { className: 'oap-stat' },
        h('span', { className: 'oap-stat-label' }, props.label),
        h('strong', { title: props.title ?? '' }, props.value),
      )
    }

    function Notice(props) {
      if (!props.notice) return null
      return h('div', { className: `oap-notice oap-notice--${props.notice.kind ?? 'info'}` }, props.notice.text)
    }

    function Panel() {
      const [state, setState] = useState({ running: false, lines: [], config: null, detected: null, qrcode: null })
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState(false)
      const [form, setForm] = useState({ wrapperPath: '', nodePath: '', httpPort: 6700, hideEnvironment: true })

      const refresh = async () => {
        try {
          const body = await api('/terminal')
          setState(body.state)
        } catch (error) {
          setNotice({ kind: 'error', text: error?.message ?? String(error) })
        }
      }

      useEffect(() => {
        void refresh()
        const timer = setInterval(refresh, POLL_MS)
        return () => clearInterval(timer)
      }, [])

      useEffect(() => {
        if (!state.config) return
        setForm({
          wrapperPath: state.config.wrapperPath ?? '',
          nodePath: state.config.nodePath ?? '',
          httpPort: state.config.httpPort ?? 6700,
          hideEnvironment: state.config.hideEnvironment !== false,
        })
      }, [state.config?.wrapperPath, state.config?.nodePath, state.config?.httpPort])

      const act = async (path, label) => {
        setBusy(true)
        setNotice(null)
        try {
          const body = await api(path, { method: 'POST' })
          if (body && body.ok === false) {
            setNotice({ kind: 'error', text: body.error ?? `${label}失败` })
          } else {
            setNotice({ kind: 'ok', text: `${label}成功` })
          }
          await refresh()
        } catch (error) {
          setNotice({ kind: 'error', text: error?.message ?? String(error) })
        } finally {
          setBusy(false)
        }
      }

      const detect = async () => {
        setBusy(true)
        setNotice(null)
        try {
          const body = await api('/detect', { method: 'POST' })
          const found = body?.detected ?? {}
          setForm((prev) => ({
            ...prev,
            wrapperPath: found.wrapperPath || prev.wrapperPath,
            nodePath: found.nodePath || prev.nodePath,
          }))
          setNotice(
            found.wrapperPath
              ? { kind: 'ok', text: `已探测到：${found.wrapperPath}` }
              : { kind: 'warn', text: '没探测到 wrapper.node：装好 QQ/NapCat，或手动填路径' },
          )
          await refresh()
        } catch (error) {
          setNotice({ kind: 'error', text: error?.message ?? String(error) })
        } finally {
          setBusy(false)
        }
      }

      const save = async () => {
        setBusy(true)
        setNotice(null)
        try {
          const body = await api('/config', {
            method: 'POST',
            body: JSON.stringify({
              wrapperPath: form.wrapperPath.trim(),
              nodePath: form.nodePath.trim(),
              httpPort: Number(form.httpPort) || 6700,
              hideEnvironment: Boolean(form.hideEnvironment),
            }),
          })
          setState((prev) => ({ ...prev, config: body.config }))
          setNotice({ kind: 'ok', text: '配置已保存' })
        } catch (error) {
          setNotice({ kind: 'error', text: error?.message ?? String(error) })
        } finally {
          setBusy(false)
        }
      }

      const qr = state.qrcode
      const detected = state.detected ?? {}
      const lines = state.lines ?? []
      const terminal = lines.join('\n') || '（还没有输出：点下面的「启动内核」）'
      const shown = (value) => (form.hideEnvironment && value ? '<已隐藏>' : value || '无')

      return h(
        'div',
        { className: 'oap-root' },
        h(
          'header',
          { className: 'oap-head' },
          h(
            'div',
            null,
            h('h2', { className: 'oap-title' }, 'QQ 协议端'),
            h('p', { className: 'oap-sub' }, '无头 QQ 内核 + OneBot 11；扫码登录，过期自动换码。'),
          ),
          h(
            'div',
            { className: 'oap-head-status' },
            h('span', { className: `oap-dot ${state.running ? 'oap-dot--ok' : 'oap-dot--bad'}` }),
            h('span', null, state.running ? '内核运行中' : '内核已停止'),
          ),
        ),

        h(
          'div',
          { className: 'oap-cards' },
          h(Stat, { label: '状态', value: state.running ? '运行中' : '已停止' }),
          h(Stat, { label: 'OneBot', value: state.endpoint?.onebot?.url || (state.config ? `http://127.0.0.1:${state.config.httpPort}/` : '—') }),
          h(Stat, { label: '账号', value: lines.find((line) => line.includes('内核就绪'))?.replace(/^.*内核就绪：/, '') ?? '未登录' }),
        ),

        h(Notice, { notice }),

        h(
          'section',
          { className: 'oap-section' },
          h('div', { className: 'oap-section-head' }, h('h3', { className: 'oap-section-title' }, '扫码登录')),
          qr
            ? h(
                'div',
                { className: 'oap-qr' },
                h('img', { src: `${API}/qrcode?t=${qr.mtime}`, alt: 'QQ 登录二维码', className: 'oap-qr-img' }),
                h('p', { className: 'oap-hint' }, '用手机 QQ 扫码；过期会自动刷新，也可以点「刷新二维码」。'),
              )
            : h('p', { className: 'oap-hint' }, '启动内核后，这里会出现二维码。'),
        ),

        h(
          'section',
          { className: 'oap-section' },
          h('div', { className: 'oap-section-head' }, h('h3', { className: 'oap-section-title' }, '终端')),
          h('pre', { className: 'oap-term' }, terminal),
        ),

        h(
          'details',
          { className: 'oap-advanced' },
          h('summary', null, '高级：环境与路径'),
          h(
            'div',
            { className: 'oap-advanced-body' },
            h(
              'p',
              { className: 'oap-hint' },
              `探测结果：wrapper ${shown(detected.wrapperPath)} · node ${shown(detected.nodePath)}（都没有时启动会自动下载便携 Node）`,
            ),
            h(
              'label',
              { className: 'oap-field' },
              h('span', { className: 'oap-label' }, 'wrapper.node 路径'),
              h('input', {
                className: 'oap-input',
                type: 'text',
                value: form.wrapperPath,
                placeholder: '留空自动探测，或填 <QQ安装目录>/.../wrapper.node',
                onChange: (event) => setForm((prev) => ({ ...prev, wrapperPath: event.target.value })),
              }),
            ),
            h(
              'label',
              { className: 'oap-field oap-field--narrow' },
              h('span', { className: 'oap-label' }, 'HTTP 端口'),
              h('input', {
                className: 'oap-input',
                type: 'number',
                value: form.httpPort,
                onChange: (event) => setForm((prev) => ({ ...prev, httpPort: event.target.value })),
              }),
            ),
            h(
              'div',
              { className: 'oap-footer-left' },
              ...[6700, 6701, 6703].map((port) =>
                h(
                  'button',
                  {
                    key: port,
                    type: 'button',
                    className: 'oap-btn oap-btn--small',
                    onClick: () => setForm((prev) => ({ ...prev, httpPort: port })),
                  },
                  String(port),
                ),
              ),
              h('span', { className: 'oap-hint' }, '包一自动发现会扫 6700 / 6701 / 6703'),
            ),
            h(
              'label',
              { className: 'oap-field' },
              h('span', { className: 'oap-label' }, 'node 路径（留空自动探测/下载）'),
              h('input', {
                className: 'oap-input',
                type: 'text',
                value: form.nodePath,
                placeholder: detected.nodePath || '留空即可',
                onChange: (event) => setForm((prev) => ({ ...prev, nodePath: event.target.value })),
              }),
            ),
            h(
              'label',
              { className: 'oap-check' },
              h('input', {
                type: 'checkbox',
                checked: Boolean(form.hideEnvironment),
                onChange: (event) => setForm((prev) => ({ ...prev, hideEnvironment: event.target.checked })),
              }),
              h('span', null, '隐藏环境路径（只影响本页显示，不影响服务端识别）'),
            ),
            h(
              'div',
              { className: 'oap-footer-left' },
              h('button', { type: 'button', className: 'oap-btn', disabled: busy, onClick: detect }, '自动探测'),
              h('button', { type: 'button', className: 'oap-btn', disabled: busy, onClick: save }, '保存配置'),
            ),
          ),
        ),

        h(
          'footer',
          { className: 'oap-footer' },
          h(
            'div',
            { className: 'oap-footer-left' },
            h(
              'button',
              {
                type: 'button',
                className: 'oap-btn oap-btn--primary',
                disabled: busy || state.running,
                onClick: () => act('/start', '启动'),
              },
              '启动内核',
            ),
            h(
              'button',
              { type: 'button', className: 'oap-btn', disabled: busy || !state.running, onClick: () => act('/stop', '停止') },
              '停止',
            ),
            h('button', { type: 'button', className: 'oap-btn', disabled: busy, onClick: () => act('/refresh', '刷新二维码') }, '刷新二维码'),
          ),
          h('span', { className: 'oap-hint' }, '扫码后把包一后端指向上面的 OneBot 地址'),
        ),

        h('style', null, CSS),
      )
    }

    function Icon(props) {
      const size = props?.size ?? 16
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 36 36', fill: 'none', 'aria-hidden': 'true', focusable: 'false', style: { display: 'block' } },
        h('rect', { x: 6, y: 6, width: 24, height: 24, rx: 5, stroke: 'currentColor', strokeWidth: 2.4 }),
        h('path', { d: 'M12 14l5 4-5 4M20 22h4', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    const CSS = `
.oap-root{display:flex;flex-direction:column;gap:16px;font-size:inherit;line-height:1.5;color:var(--dsw-alias-label-primary,#1f2328)}
.oap-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.oap-title{font-size:17px;font-weight:600;margin:0}
.oap-sub{margin:4px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary,#6e7781)}
.oap-head-status{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
.oap-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.oap-stat{display:flex;flex-direction:column;gap:2px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));min-width:0}
.oap-stat-label{font-size:11px;color:var(--dsw-alias-label-tertiary,#6e7781)}
.oap-stat strong{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oap-section{display:flex;flex-direction:column;gap:10px}
.oap-section-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.oap-section-title{font-size:14px;font-weight:600;margin:0}
.oap-qr{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:12px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));border-radius:10px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.05))}
.oap-qr-img{width:220px;height:220px;image-rendering:pixelated;background:#fff;border-radius:8px}
.oap-term{margin:0;max-height:340px;overflow:auto;background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.10));border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));border-radius:10px;padding:12px;font-family:ui-monospace,Consolas,monospace;font-size:12px;line-height:1.4;white-space:pre;tab-size:2}
.oap-btn{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));color:inherit;font-size:12px;cursor:pointer}
.oap-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.16))}
.oap-btn:disabled{opacity:.5;cursor:not-allowed}
.oap-root .oap-btn.oap-btn--primary{background:#2f6fe0!important;border-color:#2f6fe0!important;color:#fff!important;font-weight:600}
.oap-root .oap-btn.oap-btn--primary:hover:not(:disabled){background:#3b7ce8!important;border-color:#3b7ce8!important}
.oap-root .oap-btn.oap-btn--primary:disabled{background:#2f6fe0!important;border-color:#2f6fe0!important;color:#fff!important;opacity:.55}
.oap-dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:none;background:var(--dsw-alias-label-dimmed,#8b949e)}
.oap-dot--ok{background:var(--dsw-alias-label-success,#2ea043)}
.oap-dot--bad{background:var(--dsw-alias-label-error,#f85149)}
.oap-notice{padding:9px 12px;border-radius:9px;font-size:12px;border:1px solid transparent;color:var(--dsw-alias-label-primary,#1f2328);white-space:pre-line}
.oap-notice--ok{background:color-mix(in srgb,var(--dsw-alias-label-success,#2ea043) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-label-success,#2ea043) 35%,transparent)}
.oap-notice--error{background:color-mix(in srgb,var(--dsw-alias-label-error,#f85149) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-label-error,#f85149) 35%,transparent)}
.oap-notice--warn{background:color-mix(in srgb,var(--dsw-alias-label-warning,#d29922) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-label-warning,#d29922) 35%,transparent)}
.oap-notice--info{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.22))}
.oap-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22))}
.oap-footer-left{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.oap-field{display:flex;flex-direction:column;gap:4px}
.oap-field--narrow{max-width:180px}
.oap-label{font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
.oap-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#6e7781);margin:0}
.oap-input{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.10));color:inherit;font-size:13px;font-family:inherit;outline:none}
.oap-input:focus{border-color:var(--dsw-alias-brand-primary,#2f81f7)}
.oap-advanced{margin-top:6px;border-top:1px dashed var(--dsw-alias-border-l2,rgba(127,127,127,.25));padding-top:8px}
.oap-advanced summary{cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
.oap-advanced[open] summary{margin-bottom:8px}
.oap-advanced-body{display:flex;flex-direction:column;gap:8px}
.oap-btn--small{padding:4px 9px;font-size:11px}
.oap-check{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
`

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return
        slots.inject('settings.section', () =>
          slots.register({ name: 'settings.section', id: 'onebot11-qqbridge', order: 42, label: 'QQ 协议端' }, () => h(Panel)),
        )
        try {
          slots.inject('settings.section.icon', () =>
            slots.register({ name: 'settings.section.icon', id: 'onebot11-qqbridge' }, Icon),
          )
        } catch {
          /* shell without icon slot */
        }
      },
    }
  },
})

