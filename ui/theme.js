// Apply the saved preference before first paint, including in modal dialogs.
const systemDark=matchMedia('(prefers-color-scheme: dark)')
let preference='system'
try {
  const saved=localStorage.getItem('shihuo.theme')
  if (saved==='dark' || saved==='light') preference=saved
} catch { /* Session-only if the profile disallows local storage. */ }
function applyTheme() {
  document.documentElement.dataset.theme=preference==='system' ? (systemDark.matches?'dark':'light') : preference
}
applyTheme()
systemDark.addEventListener('change',applyTheme)
addEventListener('DOMContentLoaded',()=>{
  const control=document.getElementById('theme')
  control.value=preference
  control.onchange=()=>{
    preference=control.value
    applyTheme()
    try { localStorage.setItem('shihuo.theme',preference) }
    catch { notify('外观仅在本窗口生效。') }
  }
})
