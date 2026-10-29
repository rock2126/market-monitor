export function pageLoading(message){
 const indicator=document.getElementById('page-loading');
 indicator.hidden=!message;
 indicator.querySelector('[data-loading-message]').textContent=message||'';
 document.querySelector('main').setAttribute('aria-busy',String(Boolean(message)));
}
// Paint feedback before the browser starts a normal, accessible navigation.
document.querySelector('nav').addEventListener('click',event=>{
 const link=event.target.closest('a');
 if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 pageLoading('正在打开'+link.textContent.trim()+'…');
});
window.addEventListener('pageshow',event=>{if(event.persisted)pageLoading('');});
