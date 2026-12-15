window.__ModuleLoader__.load({
  id: '@local/dsh-composer-predictions',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const slot = 'conversation.input.dock';
    const css = `
      .dsh-prediction { box-sizing: border-box; display: flex; align-items: baseline; gap: 8px; min-width: 0;
        width: calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance));
        max-width: var(--dsh-composer-card-max-width); margin: 0 auto 4px; padding: 7px 10px;
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
        font: inherit; font-size: 13px; line-height: 1.45; text-align: start; cursor: pointer;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
      .dsh-prediction:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dsh-prediction:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
      .dsh-prediction-label, .dsh-prediction kbd { color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; }
      .dsh-prediction-label { flex: none; }
      .dsh-prediction-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
      .dsh-prediction kbd { flex: none; padding: 0 4px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 4px; }
      .dsh-prediction-announcement { position: absolute; width: 1px; height: 1px; padding: 0;
        margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
      @media (pointer: coarse) { .dsh-prediction kbd { display: none; } }
    `;

    function empty(input) {
      return input.draft === '' && input.attachmentIds.length === 0 && input.phase === 'plain' && input.queue.length === 0;
    }

    function Suggestion({ ctx, sessionId, turnNumber, span, inputActions, composer, menu, block, hidden, t }) {
      const button = React.useRef(null);
      const [attempt, setAttempt] = React.useState(hidden ? 0 : 1);
      const [result, setResult] = React.useState(null);
      React.useEffect(() => {
        if (!hidden && attempt === 0) setAttempt(1);
      }, [hidden, attempt]);
      React.useEffect(() => {
        if (attempt === 0) return;
        const controller = new AbortController();
        async function load() {
          const response = await ctx.connection.rpc.call('/api', 'composerPredictions/predict',
            { args: { sessionId, turnNumber } }, controller.signal);
          if (controller.signal.aborted) return;
          if (response.ok) setResult({ text: response.value });
          else setResult({ error: response.error });
        }
        load().catch(error => { if (!controller.signal.aborted) setResult({ error }); });
        return () => controller.abort();
      }, [ctx, sessionId, turnNumber, attempt]);

      const text = result?.text;
      const accept = React.useCallback(() => {
        if (!text || menu.getSnapshot().open || block.getSnapshot() || !empty(composer.state.getSnapshot())) return false;
        if (!inputActions.insertText(text, span)) return false;
        composer.focus();
        return true;
      }, [text, menu, block, composer, inputActions, span]);

      React.useLayoutEffect(() => {
        if (!text || hidden) return;
        return ctx.shortcuts.observeFixedInput(event => {
          if (event.type !== 'keydown') return;
          const { gesture, context } = event;
          if (gesture.code !== 'Tab' || gesture.shift || gesture.control || gesture.alt || gesture.meta
            || gesture.repeat || gesture.composing || gesture.defaultPrevented || context.modal !== null) return;
          const editor = context.target?.closest('[data-composer-input][contenteditable="true"]');
          if (!editor || editor.closest('[data-composer-seat]') !== button.current?.closest('[data-composer-seat]')) return;
          if (accept()) event.consume();
        });
      }, [ctx, text, hidden, accept]);

      return h(React.Fragment, null, h('style', null, css),
        h('span', { role: 'status', 'aria-atomic': true, className: 'dsh-prediction-announcement' },
          text && !hidden ? t('available') + ' ' + text : ''),
        hidden || (!text && !result?.error) ? null : result.error
          ? h('button', { type: 'button', className: 'dsh-prediction', title: result.error.message,
              onClick() { composer.focus(); setResult(null); setAttempt(value => value + 1); } },
              t(result.error.code === 'composer-predictions/timeout' ? 'retryTimeout' : 'retry'))
          : h('button', { type: 'button', ref: button, className: 'dsh-prediction',
              'aria-label': t('fill') + ' ' + text, 'aria-keyshortcuts': 'Tab', onClick: accept },
              h('span', { className: 'dsh-prediction-label' }, t('next')),
              h('span', { className: 'dsh-prediction-text' }, text), h('kbd', { 'aria-hidden': true }, 'Tab')));
    }

    function Dock({ ctx, scope, session, input, sessionId, inputActions, useProjection, useAccess, useSessionStatus, t }) {
      const turnNumber = useProjection('turnOutline', turns => {
        if (turns === undefined) return undefined;
        const latest = turns.at(-1);
        return latest?.response ? latest.turn : null;
      });
      const canPredict = useAccess('composerPredictions/predict');
      const canSend = useAccess('session/prompt');
      const pending = useSessionStatus(state => state.get(sessionId)?.pendingInteraction !== undefined);
      const block = ctx.conversation.blocks.storeFor(sessionId);
      const menu = ctx.inputTriggers.sessionOf(scope).menu;
      const blocked = React.useSyncExternalStore(block.subscribe, block.getSnapshot);
      const menuOpen = React.useSyncExternalStore(menu.subscribe, () => menu.getSnapshot().open);
      const previousTurn = React.useRef(turnNumber);
      const [offer, setOffer] = React.useState(null);

      // Opening a chat supplies a baseline. Only a subsequent completion starts a prediction.
      React.useLayoutEffect(() => {
        // Image attachments live outside the editor document and do not advance draftRev.
        if (input.attachmentIds.length > 0) {
          setOffer(null);
        } else if (turnNumber != null && previousTurn.current !== undefined && previousTurn.current !== turnNumber && empty(input)) {
          setOffer({ turnNumber, span: inputActions.captureInsertion() });
        }
        previousTurn.current = turnNumber;
      }, [turnNumber, input, inputActions]);

      if (!offer || offer.turnNumber !== turnNumber || offer.span.draftRev !== input.draftRev || !empty(input)
        || session.running || session.removed || session.subagent || session.pendingSubmissions.length
        || !canPredict || !canSend) return null;
      return h(Suggestion, { key: turnNumber, ctx, sessionId, turnNumber, span: offer.span, inputActions,
        composer: ctx.conversation.input.for(scope), menu, block, hidden: Boolean(blocked || pending || menuOpen), t });
    }

    return {
      inject: ['slots', 'locale', 'connection', 'sessions', 'conversation', 'inputTriggers', 'shortcuts'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('composerPredictions', {
          zh: { next: '下一步', fill: '填入建议', available: '按 Tab 可填入下一步建议。', retry: '未能生成下一步建议，点击重试', retryTimeout: '下一步建议已超时，点击重试' },
          en: { next: 'Next', fill: 'Use suggestion', available: 'Press Tab to use this suggestion.', retry: 'Couldn’t generate a follow-up. Click to retry.', retryTimeout: 'The suggestion timed out. Click to retry.' },
        }), 'composer-predictions: locale');
        ctx.slots.inject(slot, () => ctx.slots.register({
          name: slot, id: 'composer-predictions', order: 10, locale: 'composerPredictions',
        }, props => {
          const scope = ctx.sessions.scope(props.sessionId);
          return scope ? h(Dock, { ...props, key: props.sessionId, ctx, scope }) : null;
        }));
      },
    };
  },
});
