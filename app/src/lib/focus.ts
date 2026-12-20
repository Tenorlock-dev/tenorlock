// The dialog returns focus to the control that opened it. When that control is gone (a reopened row shows other
// buttons), focus goes to the main region instead of being lost.
export function keepFocus(opener: Element | null) {
  if (opener instanceof HTMLElement && !opener.isConnected) document.getElementById('main')?.focus()
}
