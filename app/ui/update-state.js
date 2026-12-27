// Update checking is deliberately separate from installing. A check can only
// report the current state. Installation starts from an explicit button click.

export const UPDATE_PHASE = Object.freeze({
  IDLE: 'idle',
  CHECKING: 'checking',
  CURRENT: 'current',
  AVAILABLE: 'available',
  UNSIGNED: 'unsigned',
  FAILED: 'failed',
  DISMISSED: 'dismissed',
  INSTALLING: 'installing',
  INSTALLED: 'installed',
})

export function createUpdateState() {
  return { phase: UPDATE_PHASE.IDLE, update: null, error: null, manual: false }
}

export function beginUpdateCheck(state, manual = false) {
  return { ...state, phase: UPDATE_PHASE.CHECKING, update: null, error: null, manual }
}

export function finishUpdateCheck(state, update) {
  if (!update) return { ...state, phase: UPDATE_PHASE.CURRENT, update: null, error: null }
  if (update.signed !== true) return { ...state, phase: UPDATE_PHASE.UNSIGNED, update, error: 'update-unverified' }
  return { ...state, phase: UPDATE_PHASE.AVAILABLE, update, error: null }
}

export function failUpdateCheck(state, error) {
  return { ...state, phase: UPDATE_PHASE.FAILED, update: null, error: String(error || 'update-unavailable') }
}

export function dismissUpdate(state) {
  return { ...state, phase: UPDATE_PHASE.DISMISSED, update: null, error: null }
}

export function beginUpdateInstall(state) {
  if (state.phase !== UPDATE_PHASE.AVAILABLE || !state.update || state.update.signed !== true) return state
  return { ...state, phase: UPDATE_PHASE.INSTALLING, error: null }
}

export function finishUpdateInstall(state) {
  return { ...state, phase: UPDATE_PHASE.INSTALLED, error: null }
}

export function failUpdateInstall(state, error) {
  return { ...state, phase: UPDATE_PHASE.AVAILABLE, error: String(error || 'update-unavailable') }
}
