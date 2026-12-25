// This function is inlined in the browser factory. It uses only public event metadata.
export function createHaloDefinition() {
  const kind = 'shittim-halo'
  const update = event => ({ id: String(event.data.turn), role: 'update' })
  const start = () => ({ mood: 'normal', first: null, ended: false })

  function next(state, { event }) {
    if (state.ended) return state
    const first = state.first ?? event.seq
    if (event.type === 'turn/end') {
      const reason = event.data.reason.kind
      const mood = reason === 'completed' ? 'happy' : reason === 'error' ? 'angry' : 'sad'
      return { first, mood, ended: true, time: event.time }
    }
    const mood = event.type === 'tool/call' ? 'surprise'
      : event.type === 'llm/retry' ? 'sad' : 'normal'
    return state.first === first && state.mood === mood ? state : { first, mood, ended: false }
  }

  return {
    kind, target: 'chat',
    match: {
      'turn/start': event => ({ id: String(event.data.turn), role: 'start' }),
      // Only react to a block boundary, never store text or process each token.
      'assistant/live-chunk': event => event.data.chunk.type === 'block-start' ? update(event) : null,
      'assistant/message': event => event.surfaceOp === 'append' ? update(event) : null,
      'tool/call': update,
      'llm/retry': update,
      'llm/retry-started': update,
      'turn/end': update,
    },
    start,
    update: (context, match) => next(context.state, match),
    buildViewNode(context) {
      // A paged-in fragment without the turn opening must not get a second halo.
      if (!context.start || !context.state || context.state.first === null) return null
      const location = context.start.location
      if (location.kind !== 'turn' && location.kind !== 'step') return null
      const turn = location.turn
      const process = turn.data.get('turn-process')
      // The native process control sits at evidence - 0.1. Its opening fallback
      // can precede the user's message until the first streamed block is visible.
      const anchor = process && process.controlAnchorSeq !== context.start.event.seq
        ? process.controlAnchorSeq : context.state.first
      const anchorSeq = anchor - 0.2
      const previous = context.current.get('chat')
      if (previous && previous.location === location && previous.data === context.state
        && previous.anchorSeq === anchorSeq) return previous
      return {
        key: context.key, id: context.id, kind, target: 'chat', location,
        anchorSeq, groupTree: 'turn', visibility: 'visible', data: context.state,
      }
    },
  }
}
