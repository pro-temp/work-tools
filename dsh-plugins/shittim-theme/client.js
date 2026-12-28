window.__ModuleLoader__.load({
  id: '@local/dsh-shittim-theme',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ns = 'shittim-theme'
    const sprites = __LOCAL_SPRITES__
    /* LOCAL_DEFINITION */

    const colors = (light, dark) => ({ light, dark })
    const tokens = {
      '--dsw-alias-bg-base': colors('#F7FCFF', '#161827'),
      '--dsw-specific-sidebar-fill': colors('#E3F4FF', '#1D2033'),
      '--dsw-alias-bg-layer-1': colors('#FFFFFF', '#23273B'),
      '--dsw-alias-bg-layer-2': colors('#EAF6FF', '#282D45'),
      '--dsw-alias-bg-overlay': colors('#FFFFFF', '#23273B'),
      '--dsw-alias-border-l1': colors('#C7E4F6', '#353B56'),
      '--dsw-alias-border-l2': colors('#88C7EF', '#795374'),
      '--dsw-alias-brand-primary': colors('#0672BE', '#FF82A6'),
      '--dsw-alias-label-primary': colors('#193651', '#F0F1FC'),
      '--dsw-alias-label-secondary': colors('#506D85', '#A7AFCB'),
      '--dsw-alias-state-idle-primary': colors('#58738B', '#A7AFCB'),
      '--dsw-alias-state-error-primary': colors('#BA3255', '#FF9077'),
      '--dsw-alias-state-success-primary': colors('#087765', '#76E4CE'),
      '--dsw-alias-state-warn-primary': colors('#946007', '#F7C674'),
    }
    const messages = {
      zh: {
        theme: '切换主题', title: '什亭之匣', light: '阿罗娜 · 浅色', dark: '普拉娜 · 深色',
        system: '跟随系统', decor: '光环和装饰', temporary: '当前无法保存，仅本页生效',
        normal: '常态', happy: '开心', sad: '低落', angry: '生气', surprise: '惊讶', love: '爱心',
        heart: '{mood}光环 · 点按变爱心', loved: '已变成爱心', turn: '第 {turn} 轮',
      },
      en: {
        theme: 'Switch theme', title: 'Shittim Chest', light: 'Arona · Light', dark: 'Plana · Dark',
        system: 'Use system theme', decor: 'Halos and decorations', temporary: 'Not saved. This page only.',
        normal: 'Normal', happy: 'Happy', sad: 'Sad', angry: 'Angry', surprise: 'Surprised', love: 'Heart',
        heart: '{mood} halo · Press for a heart', loved: 'Heart halo shown', turn: 'Turn {turn}',
      },
    }
    const schemeOf = snapshot => snapshot.active.colorScheme
    const accent = 'var(--dsw-alias-brand-primary)'
    const border = '1px solid var(--dsw-alias-border-l1)'
    const button = {
      display: 'inline-flex', justifyContent: 'center', alignItems: 'center', boxSizing: 'border-box',
      padding: 0, border: 0, font: 'inherit', background: 'transparent', color: 'inherit',
      cursor: 'pointer', borderRadius: 8, outlineOffset: 2,
    }

    function halo(scheme, mood, width, height, ref) {
      return h('img', {
        ref, src: sprites[scheme][mood], alt: '', draggable: false, width, height,
        style: {
          pointerEvents: 'none', display: 'block', objectFit: 'contain',
          filter: `drop-shadow(0 1px 2px ${scheme === 'dark' ? '#fa61964f' : '#078bd448'})`,
        },
      })
    }

    function Whale({ size }) {
      return h('img', {
        src: sprites.whale, alt: '', draggable: false, width: size, height: size,
        style: { display: 'block', objectFit: 'contain', pointerEvents: 'none' },
      })
    }

    function Header({ useTheme, useMediaQuery }) {
      const scheme = useTheme(schemeOf)
      const roomy = useMediaQuery('(min-width: 1080px)')
      if (!roomy) return null
      return h('span', {
        'aria-hidden': true,
        style: { display: 'inline-flex', alignItems: 'center', gap: 8, marginInlineEnd: 6, pointerEvents: 'none' },
      }, halo(scheme, 'normal', 34, 20),
      h('svg', { width: 21, height: 13, viewBox: '0 0 21 13', fill: scheme === 'dark' ? '#FF82A6' : '#17B9F4' },
        [0, 7, 14].map(x => h('path', { key: x, d: `M${x} 13l4-13h3l-4 13z`, opacity: 1 - x / 22 }))))
    }

    function Symbols({ useMediaQuery }) {
      const roomy = useMediaQuery('(min-width: 1200px)')
      if (!roomy) return null
      return h('svg', {
        'aria-hidden': true, width: 36, height: 12, viewBox: '0 0 36 12', strokeWidth: 1.35,
        strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none', style: { pointerEvents: 'none' },
      }, h('path', { d: 'M1 10 5 2 9 10Z', stroke: '#199FEA' }),
      h('path', { d: 'M15 3 21 9M21 3 15 9', stroke: '#1DC4DB' }),
      h('circle', { cx: 31, cy: 6, r: 3.6, stroke: '#FF7DA7' }))
    }

    function ChatHalo({ node, useTheme, useMediaQuery, t }) {
      const scheme = useTheme(schemeOf)
      const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
      const image = React.useRef(null)
      const { mood, ended, time } = node.data
      // Completed answers settle back to the palette's original ring, including on replay.
      const happyUntil = mood === 'happy' ? time + 4000 : 0
      const [expired, setExpired] = React.useState(0)
      const [heart, setHeart] = React.useState(0)
      React.useEffect(() => {
        const wait = happyUntil - Date.now()
        if (wait <= 0) return
        const timer = setTimeout(() => setExpired(happyUntil), wait)
        return () => clearTimeout(timer)
      }, [happyUntil])
      React.useEffect(() => {
        if (!heart) return
        const timer = setTimeout(() => setHeart(0), 1700)
        return () => clearTimeout(timer)
      }, [heart])
      const settled = happyUntil && (expired === happyUntil || Date.now() >= happyUntil)
      const face = heart ? 'love' : settled ? 'normal' : mood
      React.useEffect(() => {
        if (reduced || (ended && face === 'normal')) return
        const motion = image.current.animate(ended || heart
          ? [{ transform: 'scale(.86)' }, { transform: 'scale(1.09)' }, { transform: 'scale(1)' }]
          : [{ transform: 'translateY(1px)' }, { transform: 'translateY(-2px)' }, { transform: 'translateY(1px)' }],
        { duration: ended || heart ? 280 : 2600, iterations: ended || heart ? 1 : Infinity, easing: 'ease-in-out' })
        return () => motion.cancel()
      }, [reduced, ended, face, heart])
      const label = heart ? t('loved') : t('heart', { mood: t(face) })
      return h('button', {
        type: 'button', 'aria-label': `${t('turn', { turn: node.id })} · ${label}`,
        style: { ...button, display: 'flex', width: 52, height: 32 },
        onClick: () => setHeart(Date.now()),
      }, halo(scheme, face, 46, 27, image))
    }

    return {
      inject: ['slots', 'theme', 'locale', 'uiConversation'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(ns, messages))
        ctx.effect(() => ctx.theme.overrideTokens(ns, tokens))
        const definition = createHaloDefinition()
        const mount = (name, options, render) => ctx.slots.inject(name, () =>
          ctx.slots.register({ name, locale: ns, ...options }, render))

        const listeners = new Set()
        const subscribe = listener => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
        const decorKey = '@local/dsh-shittim-theme:decorations'
        let decorated = true
        let temporary = false
        try {
          decorated = window.localStorage.getItem(decorKey) !== 'off'
        } catch (error) {
          if (error.name !== 'SecurityError') throw error
          temporary = true
        }
        // Remove the projection too, so a hidden decoration leaves no empty chat rows.
        let removeRows = decorated ? ctx.uiConversation.events.register(definition) : null
        function setDecorated(enabled) {
          if (enabled === decorated) return
          if (enabled) removeRows = ctx.uiConversation.events.register(definition)
          else {
            removeRows()
            removeRows = null
          }
          decorated = enabled
          try {
            window.localStorage.setItem(decorKey, enabled ? 'on' : 'off')
            temporary = false
          } catch (error) {
            if (error.name !== 'SecurityError' && error.name !== 'QuotaExceededError') throw error
            temporary = true
          }
          for (const notify of listeners) notify()
        }
        const useDecorated = () => React.useSyncExternalStore(subscribe, () => decorated)
        function withDecorations(Component) {
          return function Decoration(props) {
            return useDecorated() ? h(Component, props) : null
          }
        }

        function Switcher({ t, wide, useTheme }) {
          const scheme = useTheme(schemeOf)
          const selected = useTheme(snapshot => snapshot.preference)
          const show = useDecorated()
          const popoverId = React.useId()
          const menu = React.useRef(null)
          const toggle = React.useRef(null)
          function choose(id) {
            ctx.theme.setTheme(id)
            menu.current.hidePopover()
            toggle.current.focus()
          }
          return h(React.Fragment, null,
            h('style', null, `
              /* Each bundle can be installed alone. Only arrange the two wide footer slots. */
              [data-slot="sidebar"] :has(> * > [data-slot="sidebar.settings"]):has(> * > [data-slot="sidebar.footer.action"] .shittim-toggle[data-wide]) {
                display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0; align-items: center; reading-flow: grid-rows;
                & > :has(> [data-slot="sidebar.settings"]) { grid-area: 1 / 1; min-width: 0; }
                & > :has(> [data-slot="sidebar.footer.action"]) {
                  grid-area: 1 / 2; display: flex; flex-flow: row nowrap; align-items: center; gap: 4px;
                  width: auto; padding: 0; margin-inline-end: var(--dsh-sidebar-inline-padding, 8px);
                }
              }
              .shittim-toggle:hover,.shittim-toggle:has(+ .shittim-menu:popover-open) {
                background:var(--dsw-alias-interactive-bg-hover) !important;
              }
              .shittim-menu {
                --shittim-menu-width: min(244px, 100vw - 24px);
                position: fixed; position-anchor: auto; inset: auto auto 58px 12px; margin: 0; width: var(--shittim-menu-width);
                bottom: calc(anchor(top, 50px) + 8px);
                left: max(12px, anchor(right, 0px) - var(--shittim-menu-width));
              }
              .shittim-choice:hover { background:var(--dsw-alias-bg-layer-2) !important }
              .shittim-choice:focus-visible,.shittim-toggle:focus-visible { outline:2px solid var(--dsw-alias-brand-primary) }
              .shittim-choice[aria-pressed=true] { color:var(--dsw-alias-brand-primary) !important; background:var(--dsw-alias-bg-layer-2) !important }
            `),
            h('button', {
              ref: toggle, type: 'button', className: 'shittim-toggle', popoverTarget: popoverId,
              'data-wide': wide ? '' : undefined, 'aria-label': `${t('theme')} · ${t(selected)}`, 'aria-haspopup': 'dialog',
              style: { ...button, width: 32, height: 32, flexShrink: 0, outlineOffset: -2 },
            }, h(Whale, { size: 24 })),
            h('div', {
              ref: menu, id: popoverId, className: 'shittim-menu', popover: 'auto', role: 'dialog', 'aria-label': t('theme'),
              style: {
                boxSizing: 'border-box', maxHeight: 'calc(100dvh - 72px)', overflow: 'auto',
                padding: 8, border, borderRadius: 15, fontSize: 14, fontFamily: 'inherit',
                color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-overlay)',
                boxShadow: '0 8px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent)',
              },
            },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 9px 12px' } },
              h('span', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center' } },
                halo(scheme, 'normal', 20, 12),
                h(Whale, { size: 36 })),
              h('strong', null, t('title'))),
            ['light', 'dark', 'system'].map(id => h('button', {
              key: id, type: 'button', className: 'shittim-choice', 'aria-pressed': selected === id,
              style: { ...button, gap: 12, width: '100%', padding: '9px 10px', minHeight: 40 },
              onClick: () => choose(id),
            }, id === 'system'
              ? h('svg', { width: 28, height: 16, viewBox: '0 0 28 16', 'aria-hidden': true, stroke: 'currentColor', fill: 'none', strokeWidth: 1.4 },
                h('rect', { x: 6, y: 1, width: 16, height: 11, rx: 2 }), h('path', { d: 'M14 12v3m-4 0h8' }))
              : halo(id, 'normal', 28, 17),
            h('span', { style: { flex: 1, textAlign: 'start' } }, t(id)),
            selected === id && h('span', { 'aria-hidden': true }, '✓'))),
            h('label', {
              style: { display: 'flex', minHeight: 38, alignItems: 'center', gap: 10, padding: '4px 10px 0', marginTop: 6, borderTop: border, cursor: 'pointer' },
            }, h('input', {
              type: 'checkbox', checked: show, style: { accentColor: accent, height: 16, width: 16 },
              onChange: event => setDecorated(event.target.checked),
            }), t('decor')),
            temporary && h('small', { role: 'status', style: { color: 'var(--dsw-alias-label-secondary)' } }, t('temporary'))))
        }

        mount('sidebar.footer.action', { id: 'shittim-theme-switcher', order: -2 }, Switcher)
        mount('conversation.session.header.utilities', { id: ns, order: -20 }, withDecorations(Header))
        mount('conversation.input.right', { id: ns, order: -10 }, withDecorations(Symbols))
        mount('conversation.chat.node', { key: definition.kind }, ChatHalo)
      },
    }
  },
})
