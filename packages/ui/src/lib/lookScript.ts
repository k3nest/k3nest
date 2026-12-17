/**
 * Where the browser keeps how the person wants the UI to look
 */
export const LOOK_KEY: string = 'k3nest.look.1'

/**
 * Where the browser keeps whether the sidebar is folded
 */
export const FOLDED: string = 'k3nest.sidebar'

/**
 * Runs in the head before anything is drawn, so that no wrong theme, no wrong language and no wide sidebar flashes. It is a constant, as a
 * strict content policy knows a script by its hash. A browser without light-dark() would show no colours at all: it gets a
 * plain sentence
 */
export const LOOK_SCRIPT: string = `(function(){var r=document.documentElement,l={};try{l=JSON.parse(localStorage.getItem('${LOOK_KEY}'))||{};if(localStorage.getItem('${FOLDED}')==='folded')r.dataset.nav='folded'}catch(e){}
if(l.theme==='light'||l.theme==='dark')r.dataset.theme=l.theme;if(l.transparency===false)r.dataset.transparency='off';
var t=(navigator.languages||[navigator.language||'en']).filter(function(x){return /^(zh|en)/i.test(x)})[0]||'en';
r.lang=(l.language||(/^zh/i.test(t)?'zh':'en'))==='zh'?'zh-CN':'en';
if(!(window.CSS&&CSS.supports('color','light-dark(red,red)')))document.addEventListener('DOMContentLoaded',function(){document.body.textContent=r.lang==='en'?'k3nest needs Chrome or Edge 123, Safari 17.5, Firefox 120, or newer.':'k3nest 需要 Chrome 或 Edge 123、Safari 17.5、Firefox 120 或更新的版本。'})})()`
