// What each caller of the checkpoint may do (D35 item 5). Pure: shared by the Worker, the app, the tests and the
// deploy lint. The app's service binding reaches the AppGate entrypoint only, which has exactly APP_METHODS: it
// can read K, create it on first use, and announce, confirm or withdraw its own narrowing change. Everything that
// can suspend, recreate, resolve or reopen K is on RecoveryAdmin, which the app never binds.
export const K_NAME = 'tenorlock-checkpoint-v1'
export const APP_METHODS = ['read', 'init', 'begin', 'commit', 'abort'] as const
export const ADMIN_METHODS = ['read', 'transitions', 'recreate', 'resolve', 'suspend', 'reopen'] as const
// The administrative methods the app must never reach.
export const ADMIN_ONLY = ADMIN_METHODS.filter(m => !(APP_METHODS as readonly string[]).includes(m))
